import { Injectable } from '@nestjs/common';
import {
    BuyerPricePreview,
    BuyerPricePreviewInput,
    BuyerPricePreviewResult,
    BuyerPricePreviewSelectionInput,
    BuyerPricePreviewSource,
    BuyerPricePreviewStatus,
    BuyerPricePreviewTaxStatus,
    ListingStatus,
    NotPurchasableReason,
    Permission,
    PriceListEntryType,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { ForbiddenError, UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { DefaultProductVariantBuyerPriceStrategy } from '../../../config/catalog/default-product-variant-buyer-price-strategy';
import { DefaultProductVariantPriceCalculationStrategy } from '../../../config/catalog/default-product-variant-price-calculation-strategy';
import { ConfigService } from '../../../config/config.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Country } from '../../../entity/region/country.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';
import { BuyerIdentityService } from '../../services/buyer-identity.service';
import { BuyerTargetService } from '../../services/buyer-target.service';
import { ProductVariantService } from '../../services/product-variant.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { PRICE_LIST_RESOLUTION_QUANTITIES } from '../price-list-resolver/price-list-resolver';
import { assertPriceListEntryRules } from '../price-list/price-list-rules';
import { findInCatalogOfRead } from '../utils/owner-assignment';
import { isReadableOwned, isVisibleInStore } from '../utils/owner-scope';
import { canAccessStore } from '../utils/store-of-input';

import { EntryChange, PreviewChange, PricePreviewContext } from './preview-context';

const MAX_SELECTIONS = 100;
const MAX_CONTEXTS = 10;
const MAX_CHANGES = 50;
const readLists = [Permission.ReadCatalog, Permission.ReadPriceList];
const updateLists = [Permission.UpdateCatalog, Permission.UpdatePriceList];

const limitMessages = {
    selections: 'error.buyer-price-preview-too-many-selections',
    contexts: 'error.buyer-price-preview-too-many-contexts',
    quantities: 'error.buyer-price-preview-too-many-quantities',
    changes: 'error.buyer-price-preview-too-many-changes',
};

function checkLimit(count: number, limit: number, kind: keyof typeof limitMessages) {
    if (count > limit) {
        throw new UserInputError(limitMessages[kind], { limit });
    }
}

function contextKey(s: BuyerPricePreviewSelectionInput) {
    return JSON.stringify([
        s.storeId,
        s.marketId,
        s.salesChannelId,
        s.sellerId ?? null,
        s.buyer?.customerId ?? null,
        s.buyer?.companyId ?? null,
        s.destinationCountryCode ?? null,
    ]);
}

function entryKey(change: EntryChange) {
    return JSON.stringify([change.priceListId, change.productVariantId, change.minQuantity]);
}

/** @internal */
export function groupSelections(input: BuyerPricePreviewInput) {
    if (!input.selections.length) {
        throw new UserInputError('error.buyer-price-preview-no-selections');
    }
    checkLimit(input.selections.length, MAX_SELECTIONS, 'selections');
    checkLimit(
        (input.upserts?.length ?? 0) + (input.removals?.length ?? 0) + (input.newMarketPrices?.length ?? 0),
        MAX_CHANGES,
        'changes',
    );
    const groups = new Map<string, BuyerPricePreviewSelectionInput[]>();
    const quantities = new Set<number>();
    for (const selection of input.selections) {
        const quantity = selection.quantity ?? 1;
        if (!Number.isInteger(quantity) || quantity < 1) {
            throw new UserInputError('error.buyer-price-quantity-must-be-positive');
        }
        quantities.add(quantity);
        const key = contextKey(selection);
        const group = groups.get(key) ?? [];
        group.push(selection);
        groups.set(key, group);
    }
    checkLimit(groups.size, MAX_CONTEXTS, 'contexts');
    checkLimit(quantities.size, PRICE_LIST_RESOLUTION_QUANTITIES, 'quantities');
    return groups;
}

function requireAccess(allowed: unknown): asserts allowed {
    if (!allowed) {
        throw new ForbiddenError();
    }
}

/**
 * The caller authorizes every selection and edit. The pricing strategies receive a separate
 * sessionless context per group and calculation, never the administrator or their active order.
 * @internal
 */
@Injectable()
export class PricePreview {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private buyerIdentityService: BuyerIdentityService,
        private buyerTargetService: BuyerTargetService,
        private productVariantService: ProductVariantService,
        private taxRateService: TaxRateService,
    ) {}

    async preview(ctx: RequestContext, input: BuyerPricePreviewInput) {
        const selections = groupSelections(input);
        for (const [selection] of selections.values()) {
            this.authorize(ctx, selection);
        }
        const groups = [];
        for (const group of selections.values()) {
            groups.push(await this.prepare(ctx, group));
        }
        const changes = await this.validateChanges(ctx, groups, input);
        const marketPrices = input.newMarketPrices ?? [];
        const now = new Date();
        const results = new Map<BuyerPricePreviewSelectionInput, BuyerPricePreview>();
        for (const group of groups) {
            const [current, proposed] = await Promise.all([
                this.evaluate(group, now, [], []),
                changes.length || marketPrices.length
                    ? this.evaluate(group, now, changes, marketPrices)
                    : undefined,
            ]);
            for (const selection of group.selections) {
                const key = itemKey(selection);
                results.set(selection, {
                    productVariantId: selection.productVariantId,
                    storeId: group.store.id,
                    marketId: group.market.id,
                    salesChannelId: group.salesChannel.id,
                    sellerId: selection.sellerId,
                    quantity: selection.quantity ?? 1,
                    destinationCountryCode: selection.destinationCountryCode,
                    currencyCode: group.market.currencyCode,
                    current: current.get(key) ?? unknownResult(),
                    proposed: proposed?.get(key),
                });
            }
        }
        return input.selections.map(selection => {
            const result = results.get(selection);
            requireAccess(result);
            return result;
        });
    }

    private authorize(ctx: RequestContext, selection: BuyerPricePreviewSelectionInput) {
        const { storeId, buyer, sellerId } = selection;
        // A Store context cannot switch Stores. A global selection requires the permissions
        // globally, even if the caller also holds roles on several individual Stores.
        requireAccess(ctx.apiType === 'admin' && !ctx.isSellerContext && canAccessStore(ctx, storeId));
        requireAccess(ctx.userHasPermissions([Permission.ReadStore]));
        requireAccess(ctx.userHasPermissions([Permission.ReadProduct, Permission.ReadCatalog]));
        requireAccess(ctx.userHasPermissions(readLists));
        requireAccess(ctx.userHasPermissions([Permission.ReadMarket, Permission.ReadSettings]));
        requireAccess(ctx.userHasPermissions([Permission.ReadSalesChannel, Permission.ReadSettings]));
        if (buyer) {
            requireAccess(ctx.userHasPermissions([Permission.ReadCustomer]));
        }
        if (sellerId != null) {
            // A Store role alone cannot read a Seller's price lists.
            requireAccess(
                ctx.isGlobal && ctx.userHasPermissions([Permission.ReadSeller], { kind: 'global' }),
            );
        }
    }

    private async prepare(ctx: RequestContext, selections: BuyerPricePreviewSelectionInput[]) {
        const { storeId, marketId, salesChannelId, sellerId, buyer, destinationCountryCode } = selections[0];
        const store = await this.connection.getRepository(ctx, Store).findOne({
            where: { id: storeId },
            relations: { pool: true },
        });
        const market = await this.connection.getRepository(ctx, Market).findOne({
            where: { id: marketId, storeId },
            relations: { defaultTaxZone: true, defaultShippingZone: true, countries: true },
        });
        const salesChannel = await this.connection.getRepository(ctx, SalesChannel).findOne({
            where: { id: salesChannelId, storeId },
            relations: { allowedMarkets: true },
        });
        requireAccess(store && market && salesChannel);
        requireAccess(
            !salesChannel.allowedMarkets.length ||
                salesChannel.allowedMarkets.some(m => idsAreEqual(m.id, marketId)),
        );
        if (destinationCountryCode != null) {
            requireAccess(/^[A-Z]{2}$/.test(destinationCountryCode));
            requireAccess(
                market.countries.length
                    ? market.countries.some(c => c.enabled && c.code === destinationCountryCode)
                    : await this.connection.getRepository(ctx, Country).exists({
                          where: { code: destinationCountryCode, enabled: true },
                      }),
            );
        }
        const scoped = ctx.copy({ store, market, salesChannel }, { isGlobal: false });
        if (buyer) {
            const identity = this.buyerIdentityService.forCustomer(scoped, buyer.customerId);
            const customer = await identity.getCustomer();
            requireAccess(customer && idsAreEqual(customer.poolId, store.poolId));
            if (buyer.companyId != null) {
                // Core has no Company. Only accept a membership independently supplied by a
                // configured target strategy for this Customer, without the claimed Company.
                const probe = new RequestContext({
                    apiType: 'shop',
                    store,
                    market,
                    salesChannel,
                    isAuthorized: false,
                    authorizedAsOwnerOnly: false,
                });
                const customerOnly = this.buyerIdentityService.forCustomer(probe, customer.id);
                requireAccess(await customerOnly.getCustomer());
                const targets = await this.buyerTargetService.getTargetKeys(probe, customerOnly);
                requireAccess(
                    targets.some(t => t.type === 'company' && idsAreEqual(t.targetId, buyer.companyId)),
                );
            }
        }
        const ids = [...new Set(selections.map(s => s.productVariantId))];
        const variants = await findInCatalogOfRead(scoped, this.connection, ProductVariant, ids, {
            relations: ['product', 'taxCategory'],
            where: { deletedAt: IsNull() },
        });
        requireAccess(
            variants.length === ids.length && variants.every(v => v.product && !v.product.deletedAt),
        );
        const listings = new Map<string, ID>();
        if (sellerId != null) {
            const rows = await this.connection.getRepository(ctx, Listing).find({
                where: { storeId, sellerId, productVariantId: In(ids) },
                select: { id: true, productVariantId: true, status: true },
            });
            requireAccess(rows.length === ids.length);
            for (const row of rows) {
                if (row.status === ListingStatus.LISTED) {
                    listings.set(String(row.productVariantId), row.id);
                }
            }
        }
        return { caller: ctx, scoped, store, market, salesChannel, listings, variants, selections };
    }

    private async validateChanges(
        ctx: RequestContext,
        groups: PreviewGroup[],
        input: BuyerPricePreviewInput,
    ) {
        const changes: EntryChange[] = [
            ...(input.upserts ?? []).map(({ priceListId, entry }) => ({
                priceListId,
                productVariantId: entry.productVariantId,
                minQuantity: entry.minQuantity ?? 1,
                entry,
            })),
            ...(input.removals ?? []).map(removal => ({ ...removal, minQuantity: removal.minQuantity ?? 1 })),
        ];
        const seen = new Set<string>();
        const addKey = (key: string, productVariantId: ID, minQuantity: number) => {
            if (seen.has(key)) {
                throw new UserInputError('error.price-list-entry-duplicate', {
                    productVariantId,
                    minQuantity,
                });
            }
            seen.add(key);
        };
        for (const price of input.newMarketPrices ?? []) {
            const { storeId, marketId, productVariantId } = price;
            const group = groups.find(g =>
                g.selections.some(
                    s =>
                        s.sellerId == null &&
                        idsAreEqual(s.storeId, storeId) &&
                        idsAreEqual(s.marketId, marketId) &&
                        idsAreEqual(s.productVariantId, productVariantId),
                ),
            );
            requireAccess(
                group && ctx.userHasPermissions([Permission.CreatePriceList, Permission.CreateCatalog]),
            );
            requireAccess(ctx.userHasPermissions(updateLists));
            const variant = group.variants.find(v => idsAreEqual(v.id, productVariantId));
            requireAccess(variant && isVisibleInStore(variant.product, storeId));
            addKey(JSON.stringify(['new', storeId, marketId, productVariantId]), productVariantId, 1);
            assertPriceListEntryRules({ isGlobal: false, isBase: false }, [
                {
                    productVariantId,
                    minQuantity: 1,
                    type: PriceListEntryType.FIXED_PRICE,
                    price: price.price,
                },
            ]);
        }
        if (!changes.length) {
            return [];
        }
        requireAccess(ctx.userHasPermissions(updateLists));
        const lists = await this.loadLists(
            ctx,
            groups,
            changes.map(c => c.priceListId),
        );
        const validated = [];
        for (const change of changes) {
            const { priceListId, productVariantId, minQuantity, entry } = change;
            addKey(entryKey(change), productVariantId, minQuantity);
            const list = lists.get(String(priceListId));
            requireAccess(list);
            const isGlobal = list.ownerStoreId == null && list.ownerSellerId == null;
            if (isGlobal || list.ownerSellerId != null) {
                requireAccess(ctx.isGlobal && ctx.userHasPermissions(updateLists, { kind: 'global' }));
            }
            requireAccess(
                groups.some(group => {
                    if (group.market.currencyCode !== list.currencyCode || !inScope(group, list)) {
                        return false;
                    }
                    const variant = group.variants.find(v => idsAreEqual(v.id, productVariantId));
                    if (!variant) {
                        return false;
                    }
                    if (list.ownerSellerId != null) {
                        return (
                            variant.product.ownerSellerId == null ||
                            idsAreEqual(variant.product.ownerSellerId, list.ownerSellerId)
                        );
                    }
                    return isVisibleInStore(variant.product, list.ownerStoreId);
                }),
            );
            if (entry) {
                assertPriceListEntryRules({ isGlobal, isBase: list.isBase }, [{ ...entry, minQuantity }]);
            } else if (minQuantity < 1) {
                throw new UserInputError('error.price-list-entry-min-quantity');
            }
            validated.push({ ...change, list });
        }
        if (input.removals?.length) {
            const count = await this.connection.getRepository(ctx, PriceListEntry).count({
                where: input.removals.map(({ priceListId, productVariantId, minQuantity }) => ({
                    priceListId,
                    productVariantId,
                    minQuantity: minQuantity ?? 1,
                })),
            });
            if (count !== input.removals.length) {
                throw new UserInputError('error.price-list-entries-not-found');
            }
        }
        return validated;
    }

    /** Fetch only the requested owners and IDs. Never enumerate a Store's contracts. */
    private async loadLists(ctx: RequestContext, groups: PreviewGroup[], ids: ID[]) {
        const result = new Map<string, PriceList>();
        if (!ids.length) {
            return result;
        }
        const id = In([...new Set(ids)]);
        const stores = groups.map(group => group.store.id);
        const sellers = groups.flatMap(group => group.selections[0].sellerId ?? []);
        const lists = await this.connection.getRepository(ctx, PriceList).find({
            where: [
                { id, ownerStoreId: IsNull(), ownerSellerId: IsNull() },
                { id, ownerStoreId: In(stores), ownerSellerId: IsNull() },
                ...(sellers.length ? [{ id, ownerSellerId: In(sellers) }] : []),
            ],
        });
        for (const list of lists) {
            requireAccess(isReadableOwned(ctx, list));
            result.set(String(list.id), list);
        }
        requireAccess(result.size === new Set(ids.map(String)).size);
        // A contract may target thousands of customers. The pricing query matches the actual
        // keys. Check permissions by target type, without loading or exposing those identities.
        const targets = await this.connection
            .getRepository(ctx, PriceListTarget)
            .createQueryBuilder('target')
            .select('target.type', 'type')
            .distinct(true)
            .where('target.priceListId IN (:...ids)', { ids: lists.map(list => list.id) })
            .getRawMany<{ type: string }>();
        for (const { type } of targets) {
            switch (type) {
                case PUBLIC_BUYER_TARGET_TYPE:
                case 'salesChannel':
                    break;
                case 'customer':
                case 'customerGroup':
                    requireAccess(ctx.userHasPermissions([Permission.ReadCustomer]));
                    break;
                default:
                    // Plugin targets have no general Admin authorization contract.
                    requireAccess(ctx.userHasPermissions([Permission.SuperAdmin], { kind: 'global' }));
            }
        }
        return result;
    }

    private async evaluate(
        group: PreviewGroup,
        now: Date,
        changes: PreviewChange[],
        marketPrices: NonNullable<BuyerPricePreviewInput['newMarketPrices']>,
    ) {
        const { store, market, salesChannel, listings, selections } = group;
        const { sellerId, buyer, destinationCountryCode } = selections[0];
        const ctx = new PricePreviewContext(
            { store, market, salesChannel },
            {
                now,
                sellerId,
                listings,
                destinationCountryCode,
                changes: changes.filter(change => inScope(group, change.list)),
                marketPrices: marketPrices.filter(
                    price => sellerId == null && idsAreEqual(price.storeId, store.id),
                ),
            },
        );
        const items = [...new Map(selections.map(s => [itemKey(s), s])).values()];
        const results = new Map<string, BuyerPricePreviewResult>();
        const { productVariantBuyerPriceStrategy, productVariantPriceCalculationStrategy } =
            this.configService.catalogOptions;
        const knownSource =
            productVariantBuyerPriceStrategy.constructor === DefaultProductVariantBuyerPriceStrategy &&
            productVariantPriceCalculationStrategy.constructor ===
                DefaultProductVariantPriceCalculationStrategy;
        // An extension can consult unrelated data, even when it happens to return the same
        // amount as a catalog entry. It has no contract for simulating a changed list.
        if (!knownSource && (changes.length || marketPrices.length)) {
            for (const item of items) {
                results.set(itemKey(item), unknownResult());
            }
            return results;
        }
        const identity = this.buyerIdentityService.forCustomer(ctx, buyer?.customerId, {
            companyId: buyer?.companyId,
        });
        if (buyer) {
            requireAccess(await identity.getCustomer());
        }
        const variants = new Map(group.variants.map(v => [String(v.id), new ProductVariant(v)]));
        const inputs = items.map(({ productVariantId, quantity }) => {
            const variant = variants.get(String(productVariantId));
            requireAccess(variant);
            return { variant, quantity: quantity ?? 1 };
        });
        const offers = await this.productVariantService.previewOffers(ctx, inputs, identity);
        const { overlay } = ctx;
        await this.loadLists(group.caller, [group], overlay.sourceListIds());
        for (const [index, item] of items.entries()) {
            const key = itemKey(item);
            const offer = offers[index];
            if (!offer) {
                results.set(key, unknownResult());
                continue;
            }
            const { buyerPrice, purchasable } = offer;
            const reason = purchasable.reason && NotPurchasableReason[purchasable.reason];
            const result: BuyerPricePreviewResult = {
                ...unknownResult(),
                status:
                    reason === NotPurchasableReason.PRICE_MISSING
                        ? BuyerPricePreviewStatus.MISSING
                        : reason
                          ? BuyerPricePreviewStatus.UNAVAILABLE
                          : BuyerPricePreviewStatus.PRICED,
                isPurchasable: purchasable.isPurchasable,
                reason,
            };
            results.set(key, result);
            if (!buyerPrice) {
                continue;
            }
            const source = knownSource && overlay.sourceOf(key);
            if (source) {
                result.source =
                    source.priceListId == null
                        ? BuyerPricePreviewSource.NEW_MARKET_PRICE
                        : source.minQuantity == null
                          ? BuyerPricePreviewSource.PRICE_LIST_ADJUSTMENT
                          : BuyerPricePreviewSource.PRICE_LIST_ENTRY;
                result.priceListId = source.priceListId ?? undefined;
                result.minQuantity = source.minQuantity ?? undefined;
                result.amount = source.price;
                result.pricesIncludeTax = source.pricesIncludeTax ?? market.pricesIncludeTax;
            }
            const tax = overlay.taxOf(item.productVariantId);
            if (!tax) {
                continue;
            }
            const { taxCategory } = inputs[index].variant;
            const applicable = await this.taxRateService.findApplicableTaxRate(ctx, tax, taxCategory);
            const included = result.pricesIncludeTax
                ? await this.taxRateService.findIncludedTaxRate(ctx, market, taxCategory)
                : undefined;
            result.taxCountryCode = tax.countryCode;
            if (group.scoped.userHasPermissions([Permission.ReadSettings, Permission.ReadZone])) {
                result.taxZoneId = tax.zone.id;
            }
            if (group.scoped.userHasPermissions([Permission.ReadSettings, Permission.ReadTaxRate])) {
                result.applicableTaxRate = applicable?.value;
                result.includedTaxRate = included?.value;
            }
            if (applicable && (!result.pricesIncludeTax || included)) {
                result.price = buyerPrice.price;
                result.taxStatus = BuyerPricePreviewTaxStatus.ESTIMATED;
                result.estimatedPriceWithTax = buyerPrice.priceWithTax;
            } else if (result.pricesIncludeTax === false) {
                result.price = buyerPrice.price;
            }
        }
        return results;
    }
}

type PreviewGroup = Awaited<ReturnType<PricePreview['prepare']>>;

function inScope(group: PreviewGroup, list: PriceList) {
    const { sellerId } = group.selections[0];
    return sellerId == null
        ? isVisibleInStore(list, group.store.id)
        : list.ownerSellerId != null && idsAreEqual(sellerId, list.ownerSellerId);
}

function itemKey(item: BuyerPricePreviewSelectionInput) {
    return `${item.productVariantId}:${item.quantity ?? 1}`;
}

function unknownResult(): BuyerPricePreviewResult {
    return {
        status: BuyerPricePreviewStatus.UNKNOWN,
        source: BuyerPricePreviewSource.UNKNOWN,
        taxStatus: BuyerPricePreviewTaxStatus.UNKNOWN,
    };
}
