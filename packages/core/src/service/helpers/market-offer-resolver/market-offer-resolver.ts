import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError, NotPurchasableCause } from '../../../common/error/errors';
import { ProductVariantOffer } from '../../../config/catalog/offer-selection-strategy';
import { ConfigService } from '../../../config/config.service';
import { IN_LIST_CHUNK_SIZE } from '../../../connection/in-list-chunk-size';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { ProductVariantService } from '../../services/product-variant.service';
import { ProductPriceApplicator } from '../product-price-applicator/product-price-applicator';
import { StoreAssignmentService } from '../store-assignment/store-assignment.service';
import { catalogGateFailsCondition, findCatalogGates } from '../store-enabled-checker/catalog-gates';
import { isEnabledInStore } from '../store-enabled-checker/store-enabled-checker';

/**
 * @description
 * The ids of the Products and ProductVariants which a Store lists.
 *
 * @docsCategory service-helpers
 * @docsPage MarketOfferResolver
 * @since 4.0.0
 */
export interface StoreListings {
    /** The Products which the Store offers: by the shop, or by a Seller's `LISTED` Listing of a variant */
    products: Set<string>;
    /** The ProductVariants which the shop itself lists */
    variants: Set<string>;
}

/**
 * @description
 * What a Market sells of a ProductVariant.
 *
 * @docsCategory service-helpers
 * @docsPage MarketOfferResolver
 * @since 4.0.0
 */
export interface ResolvedMarketOffer {
    variant: ProductVariant;
    /** Whether the shop or a Seller sells the variant in the Market */
    enabled: boolean;
    /** The offer whose price is shown. Undefined when none of the offers was selected. */
    shown: ProductVariantOffer | undefined;
    /** The offers which have a price */
    priced: ProductVariantOffer[];
    inStock: boolean;
    /** Why the variant cannot be bought in the Market, or null when it can */
    notPurchasableReason: NotPurchasableCause | null;
}

/**
 * @description
 * Whether the error of {@link MarketOfferResolver} means that the Market has no active tax zone, so
 * that its prices cannot be calculated. An indexer skips such a Market, and goes on with the others.
 *
 * @docsCategory service-helpers
 * @docsPage MarketOfferResolver
 * @since 4.0.0
 */
export function isNoActiveTaxZoneError(error: unknown): boolean {
    return error instanceof InternalServerError && error.message === 'error.no-active-tax-zone';
}

/**
 * @description
 * Decides what a Market sells of a batch of ProductVariants, for a search index: the buy box, and
 * whether it can be bought there. A search plugin calls it with a context for each Market and
 * stores the result, so that its `SearchResult.purchasable` means the same as that of the
 * {@link DefaultSearchPlugin}.
 *
 * The result holds for every buyer. It does not use the buyer price strategy, buyer visibility or
 * the assortment of the SalesChannel, which a search checks when it runs. For the status of one
 * variant in a request, use `ProductVariantService.getPurchasableStatus()`.
 *
 * @docsCategory service-helpers
 * @docsPage MarketOfferResolver
 * @docsWeight 0
 * @since 4.0.0
 */
@Injectable()
export class MarketOfferResolver {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private productPriceApplicator: ProductPriceApplicator,
        private productVariantService: ProductVariantService,
        private storeAssignmentService: StoreAssignmentService,
    ) {}

    /**
     * @description
     * Which of the Products and ProductVariants the Store lists. A Product is listed when it is
     * offered there (see `StoreCatalogCondition`): by the shop, or by a Seller's `LISTED` Listing
     * of one of its variants, so that the Sellers' offers are on sale where the shop does not sell
     * the Product. The shop's own offer still needs its variant's Listing.
     */
    async getStoreListings(
        ctx: RequestContext,
        storeId: ID,
        productIds: ID[],
        variantIds: ID[],
    ): Promise<StoreListings> {
        const [products, variants] = await Promise.all([
            this.storeAssignmentService.getIdsListedInStore(ctx, Product, productIds, storeId, 'offered'),
            this.storeAssignmentService.getIdsListedInStore(ctx, ProductVariant, variantIds, storeId),
        ]);
        return { products, variants };
    }

    /**
     * @description
     * What the Market of the context sells of the variants, in their order. The price is the buy
     * box: the default offer, which the configured {@link OfferSelectionStrategy} selects with no
     * buyer among the shop's offer, if the Store sells the variant itself, and the offers of the
     * Sellers with a `LISTED` Listing. Tax is that of the Market's default tax zone, as for any
     * price without an Order.
     *
     * The variants need their `taxCategory`. `products` holds the Product of each variant by its id,
     * and `listings` is the result of `getStoreListings()` for the Store of the context. The given
     * variants are not changed, so the OfferSelectionStrategy finds the prices in the offers, and
     * not on the variant.
     */
    async resolve(
        ctx: RequestContext,
        variants: ProductVariant[],
        products: ReadonlyMap<string, Product>,
        listings: StoreListings,
    ): Promise<ResolvedMarketOffer[]> {
        if (!variants.length) {
            return [];
        }
        await this.productPriceApplicator.preloadStorePrices(ctx, variants);
        const notInMarket = await this.getNotInMarket(ctx, variants);
        const { offerSelectionStrategy } = this.configService.catalogOptions;
        return Promise.all(
            variants.map(async variant => {
                const product = products.get(String(variant.productId));
                if (!product) {
                    throw new InternalServerError(
                        `The Product ${String(variant.productId)} of the ProductVariant ${String(variant.id)} was not given to MarketOfferResolver.resolve()`,
                    );
                }
                const productListed = listings.products.has(String(product.id));
                const shopSells =
                    product.enabled &&
                    productListed &&
                    isEnabledInStore(variant.enabled, listings.variants.has(String(variant.id)));
                const { shop, sellers } = await this.getOffers(ctx, variant);
                const offers = shopSells ? [shop, ...sellers] : sellers;
                // A variant which no offer sells, such as a disabled one, keeps the shop's price, as
                // the Admin API shows it
                const buyBox = sellers.length
                    ? await offerSelectionStrategy.selectOffer(ctx, variant, offers)
                    : shopSells
                      ? shop
                      : undefined;
                const shown = buyBox ?? (offers.length ? undefined : shop);
                const isNotInMarket = notInMarket.has(String(variant.id));
                const enabled = productListed && (shopSells || 0 < sellers.length) && !isNotInMarket;
                return {
                    variant,
                    enabled,
                    shown,
                    priced: offers.filter(offer => offer.price != null && offer.priceWithTax != null),
                    inStock: 0 < (shown ?? shop).saleableStock,
                    // Without a buy box, no offer has a price which can be bought
                    notPurchasableReason: enabled
                        ? buyBox
                            ? (buyBox.purchasable.reason ?? null)
                            : 'PRICE_MISSING'
                        : isNotInMarket
                          ? 'NOT_IN_MARKET'
                          : 'NOT_LISTED',
                };
            }),
        );
    }

    /**
     * The offers of the variant in the Market of the context, without buyer: the shop's, whether or
     * not the Store sells the variant itself, and those of the Sellers with a `LISTED` Listing in
     * the Store.
     */
    private async getOffers(
        ctx: RequestContext,
        variant: ProductVariant,
    ): Promise<{ shop: ProductVariantOffer; sellers: ProductVariantOffer[] }> {
        const catalogOffers = await this.productPriceApplicator.getCatalogOffers(ctx, variant);
        const shopVariant = await this.productPriceApplicator.copyWithOfferPrice(ctx, variant, null);
        const shop = this.toOffer(
            shopVariant,
            null,
            null,
            await this.productVariantService.getSaleableStockLevel(ctx, shopVariant),
        );
        const sellers: ProductVariantOffer[] = [];
        for (const { sellerId, listingId } of catalogOffers?.sellers.values() ?? []) {
            const offerVariant = await this.productPriceApplicator.copyWithOfferPrice(ctx, variant, sellerId);
            const stock = await this.productVariantService.getSaleableStockLevel(ctx, offerVariant, {
                sellerId,
            });
            sellers.push(this.toOffer(offerVariant, sellerId, listingId, stock));
        }
        return { shop, sellers };
    }

    private toOffer(
        variant: ProductVariant,
        sellerId: ID | null,
        listingId: ID | null,
        saleableStock: number,
    ): ProductVariantOffer {
        const price = variant.listPrice == null ? null : variant.price;
        const priceWithTax = variant.listPrice == null ? null : variant.priceWithTax;
        const reason = price == null ? 'PRICE_MISSING' : saleableStock <= 0 ? 'OUT_OF_STOCK' : undefined;
        return {
            sellerId,
            listingId,
            price,
            priceWithTax,
            saleableStock,
            purchasable: reason ? { isPurchasable: false, reason } : { isPurchasable: true },
        };
    }

    /**
     * The ids of the variants which are not in the assortment of the context's Market, by
     * themselves or through their Product
     */
    private async getNotInMarket(ctx: RequestContext, variants: ProductVariant[]): Promise<Set<string>> {
        const repository = this.connection.getRepository(ctx, ProductVariant);
        const gates = await findCatalogGates(repository.manager, ctx);
        if (gates.marketId == null) {
            return new Set();
        }
        const notInMarket = new Set<string>();
        for (const ids of chunk(
            variants.map(v => v.id),
            IN_LIST_CHUNK_SIZE,
        )) {
            const qb = repository
                .createQueryBuilder('variant')
                .select('variant.id', 'id')
                .where('variant.id IN (:...assortmentVariantIds)', { assortmentVariantIds: ids });
            const condition = catalogGateFailsCondition(qb, gates, 'variant', 'NOT_IN_MARKET');
            if (!condition) {
                return notInMarket;
            }
            const rows = await qb.andWhere(condition).getRawMany<{ id: ID }>();
            rows.forEach(row => notInMarket.add(String(row.id)));
        }
        return notInMarket;
    }
}
