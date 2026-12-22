import type {
    BuyerPricePreviewMarketPriceInput,
    CreatePriceListEntryInput,
} from '@vendure/common/lib/generated-types';
import type { ID } from '@vendure/common/lib/shared-types';
import type { SelectQueryBuilder } from 'typeorm';

import { RequestContext, RequestContextScope } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import type { TaxOrigin } from '../../../config/tax/tax-zone-strategy';
import type { Order } from '../../../entity/order/order.entity';
import type { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import type { PriceList } from '../../../entity/price-list/price-list.entity';
import type { Zone } from '../../../entity/zone/zone.entity';
import type { PriceListCatalogOffers, PriceListResolvedPrice } from '../price-resolver/price-resolver';

/** @internal */
export interface EntryChange {
    priceListId: ID;
    productVariantId: ID;
    minQuantity: number;
    entry?: CreatePriceListEntryInput;
}

/** @internal */
export type PreviewChange = EntryChange & { list: PriceList };

interface PreviewInput {
    now: Date;
    sellerId?: ID | null;
    listings: Map<string, ID>;
    destinationCountryCode?: string | null;
    changes: PreviewChange[];
    marketPrices: BuyerPricePreviewMarketPriceInput[];
}

/** @internal */
export interface ResolvedSource {
    price: number;
    pricesIncludeTax: boolean | null;
    priceListId: ID | null;
    minQuantity: number | null;
}

/**
 * @internal
 * `catalog` resolves the public price at one unit, which the default buyer price strategy returns
 * for a public buyer at one unit. `buyer` resolves the price for the buyer's targets and quantity.
 */
export type PreviewResolutionKind = 'catalog' | 'buyer';

/**
 * @internal
 * The tax of the selected destination cannot be estimated without a real Order. The offer preview
 * catches it and leaves the offer out. When a strategy lets it through elsewhere, it reaches the
 * client as an internal server error with a message that says why.
 */
export class PreviewTaxUnavailableError extends InternalServerError {
    constructor() {
        super('error.buyer-price-preview-tax-unavailable');
    }
}

/**
 * The only way pricing and gate code reads a buyer price preview. Each module that reads price
 * list entries, their existence, an offer's Listing, a tax zone or shared buyer data asks this
 * overlay, so that a preview applies one set of rules wherever the saved data would be read.
 * Outside a preview, {@link previewOverlayOf} returns `undefined` and nothing changes.
 * @internal
 */
export class PreviewOverlay {
    private readonly sources = new Map<string, ResolvedSource>();
    private readonly taxes = new Map<string, { zone: Zone; countryCode?: string }>();

    constructor(private readonly input: PreviewInput) {}

    /** The offer of the preview: `null` for the shop's offer. */
    get sellerId(): ID | null {
        return this.input.sellerId ?? null;
    }

    /**
     * The proposed entries and new Market prices that one price list query reads in place of
     * the saved entries, and a function to record the source of each winning price.
     */
    apply(scope: { storeId: ID; marketId: ID; sellerId?: ID | null }, kind: PreviewResolutionKind) {
        // A new Market price is a public price of the Store's shop, never of a Seller.
        const marketPrices =
            scope.sellerId != null
                ? []
                : this.input.marketPrices.filter(
                      price =>
                          String(price.marketId) === String(scope.marketId) &&
                          String(price.storeId) === String(scope.storeId),
                  );
        return {
            now: this.input.now,
            changes: this.input.changes,
            marketPrices,
            record: (key: string, source: ResolvedSource) => this.sources.set(`${kind}:${key}`, source),
        };
    }

    /**
     * Only the previewed offer is in the catalog: the shop's, or the Seller's with an approved
     * Listing. Both are priced by the same single-owner query as the buyer quantities.
     */
    catalogOffers(
        prices: Array<[ID, PriceListResolvedPrice | undefined]>,
    ): Map<string, PriceListCatalogOffers> {
        const { sellerId } = this;
        const offers = new Map<string, PriceListCatalogOffers>();
        for (const [id, price] of prices) {
            const listingId = this.input.listings.get(String(id));
            const offer: PriceListCatalogOffers = { sellers: new Map() };
            if (sellerId == null) {
                offer.shop = price;
            } else if (listingId != null) {
                offer.sellers.set(String(sellerId), { sellerId, listingId, price });
            }
            offers.set(String(id), offer);
        }
        return offers;
    }

    /**
     * Applies the proposed entries to the Store-wide existence of a price, which the listing
     * gate reads. Existence holds even when the edited tier would not win in this Market,
     * currency or quantity. Removing the last entry removes the evidence of a price.
     * Replacing an entry on the same key cannot change existence.
     */
    async existsInStore(
        qb: SelectQueryBuilder<PriceListEntry>,
        entryAlias: string,
        variantIds: readonly ID[],
        load: () => Promise<Set<string>>,
    ): Promise<Set<string>> {
        this.input.changes.forEach((change, i) => {
            if (!change.entry) {
                qb.andWhere(
                    `NOT (${entryAlias}.priceListId = :list${i} AND ${entryAlias}.productVariantId = :variant${i} AND ${entryAlias}.minQuantity = :tier${i})`,
                    {
                        [`list${i}`]: change.priceListId,
                        [`variant${i}`]: change.productVariantId,
                        [`tier${i}`]: change.minQuantity,
                    },
                );
            }
        });
        const priced = await load();
        const requested = new Set(variantIds.map(String));
        for (const { list, entry } of this.input.changes) {
            if (
                entry &&
                list.enabled &&
                list.ownerSellerId == null &&
                requested.has(String(entry.productVariantId))
            ) {
                priced.add(String(entry.productVariantId));
            }
        }
        for (const price of this.input.marketPrices) {
            if (requested.has(String(price.productVariantId))) {
                priced.add(String(price.productVariantId));
            }
        }
        return priced;
    }

    /** A Seller's offer is listed by its LISTED Listing, loaded when the preview was authorized. */
    isSellerOfferListed(variantId: ID): boolean {
        return this.input.listings.has(String(variantId));
    }

    /**
     * The tax estimate for the selected destination. Only a tax zone strategy that sets
     * `taxZoneSource` reads nothing of the Order but its shipping country. Another strategy may
     * need the full Order, its lines or its billing address, so it makes the estimate unavailable.
     */
    taxEstimate(taxZoneFromShippingCountry: boolean, order: Order | undefined, origin?: TaxOrigin) {
        const destination = this.input.destinationCountryCode;
        if (destination && !order) {
            if (!taxZoneFromShippingCountry) {
                throw new PreviewTaxUnavailableError();
            }
            // Both the zone and country selectors read shippingAddress.countryCode. This
            // projection stays local to tax resolution and never reaches the buyer strategy.
            order = { shippingAddress: { countryCode: destination } } as Order;
        }
        const recordsOffer = this.sellerId == null || origin?.sellerId === this.sellerId;
        return {
            order,
            unavailable: (): never => {
                throw new PreviewTaxUnavailableError();
            },
            record: (variantId: ID, zone: Zone, countryCode?: string) => {
                if (recordsOffer) {
                    this.taxes.set(String(variantId), { zone, countryCode });
                }
            },
        };
    }

    /**
     * The source of the buyer price of `variantId:quantity`. The default buyer price strategy
     * returns the catalog price for a public buyer at one unit without a buyer resolution.
     */
    sourceOf(key: string): ResolvedSource | undefined {
        return this.sources.get(`buyer:${key}`) ?? this.sources.get(`catalog:${key}`);
    }

    /** The lists of every recorded source, for the caller's read check. */
    sourceListIds(): ID[] {
        return [...this.sources.values()].flatMap(source => source.priceListId ?? []);
    }

    taxOf(variantId: ID) {
        return this.taxes.get(String(variantId));
    }
}

/**
 * One isolated buyer, offer and destination. The proposed calculation never shares a
 * variant or a request cache with the current calculation. No Order or Session is needed.
 * @internal
 */
export class PricePreviewContext extends RequestContext {
    readonly overlay: PreviewOverlay;

    constructor(scope: RequestContextScope, input: PreviewInput) {
        super({
            store: scope.store,
            market: scope.market,
            salesChannel: scope.salesChannel,
            apiType: 'shop',
            isAuthorized: false,
            authorizedAsOwnerOnly: false,
        });
        this.overlay = new PreviewOverlay(input);
    }
}

/**
 * The overlay of a buyer price preview, or `undefined` for every other request.
 * @internal
 */
export function previewOverlayOf(ctx: RequestContext): PreviewOverlay | undefined {
    return ctx instanceof PricePreviewContext ? ctx.overlay : undefined;
}
