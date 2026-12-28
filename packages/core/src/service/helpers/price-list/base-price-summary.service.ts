import { Injectable } from '@nestjs/common';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { chunk, compareIds } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import DataLoader from 'dataloader';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { IN_LIST_CHUNK_SIZE } from '../../../connection/in-list-chunk-size';
import { applyOwnerFilter } from '../../../connection/scope/owner-filter';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { getOwnerOf, getReadScope } from '../scope/owner-scope';
import { StoreAssignmentService } from '../store-assignment/store-assignment.service';
import { ASSORTMENT_LINKS, CatalogLinkProperty, getJunction } from '../store-enabled-checker/catalog-gates';

import { BasePriceService } from './base-price.service';

/**
 * @description
 * A base price which applies to a ProductVariant, or with a `price` of `null` a base price which a
 * Store lacks: the variant is in its catalog, listed or paused, a Market of the Store sells it in the
 * currency, and neither the Store's base list nor the global default list prices it.
 *
 * @internal
 */
export interface VariantBasePriceSummary {
    currencyCode: CurrencyCode;
    price: number | null;
    pricesIncludeTax: boolean | null;
    priceListId: ID;
    priceList: PriceList;
    /** The Store which owns the list. `null` for a global default list and for a Seller's base list. */
    storeId: ID | null;
    /** The other entries of the variant in the currency, in every list that the context can read. */
    otherEntryCount: number;
}

/** A base price which the Store lacks. */
interface MissingBasePrice {
    productVariantId: ID;
    storeId: ID;
    currencyCode: CurrencyCode;
}

/**
 * @description
 * Summarises the base prices of ProductVariants for a list of variants: one row for each base price
 * of the {@link BasePriceService} which applies, and one for each which is missing.
 *
 * * A global context has the prices of the global default lists and of the base list of every Store.
 * * A Store context has the prices which the Store sells at: its own, or else the global default.
 * * A Seller context has the prices of the Seller's own base lists.
 *
 * A list of a currency which no Market of the Store sells in does not apply. A Store keeps its base
 * list when it stops selling in a currency.
 *
 * @internal
 */
@Injectable()
export class BasePriceSummaryService {
    constructor(
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
        private basePriceService: BasePriceService,
        private storeAssignmentService: StoreAssignmentService,
    ) {}

    /**
     * @description
     * The summaries of the variant, ordered by currency, then the global list before those of the
     * Stores, then by list id. The variants of one request are read together.
     */
    getSummaries(ctx: RequestContext, productVariantId: ID): Promise<VariantBasePriceSummary[]> {
        return this.requestContextCache
            .get(
                ctx,
                CacheKey.ProductVariantBasePriceSummariesLoader,
                () =>
                    // `cache: false`, so a price written earlier in the request is not masked
                    new DataLoader<ID, VariantBasePriceSummary[]>(
                        async ids => {
                            const summaries = await this.findSummaries(ctx, unique([...ids]));
                            return ids.map(id => summaries.get(String(id)) ?? []);
                        },
                        { cache: false, maxBatchSize: IN_LIST_CHUNK_SIZE },
                    ),
            )
            .load(productVariantId);
    }

    private async findSummaries(
        ctx: RequestContext,
        productVariantIds: ID[],
    ): Promise<Map<string, VariantBasePriceSummary[]>> {
        const [variants, prices, entryCounts, marketsByStore] = await Promise.all([
            this.findVariants(ctx, productVariantIds),
            this.basePriceService.getPrices(
                ctx,
                productVariantIds,
                ctx.isGlobal ? { withStorePrices: true } : { withGlobalDefaults: true },
            ),
            this.countEntries(ctx, productVariantIds),
            this.findMarketsByStore(ctx),
        ]);
        const soldCurrencies = new Set([...marketsByStore.values()].flat().map(m => m.currencyCode));
        const applies = (list: PriceList, variant: ProductVariant) => {
            const owner = getOwnerOf(list);
            if (owner.kind === 'seller') {
                return true;
            }
            if (owner.kind === 'store') {
                const markets = marketsByStore.get(String(owner.storeId));
                return markets?.some(m => m.currencyCode === list.currencyCode) ?? false;
            }
            // The global lists price global Products only
            return getOwnerOf(variant.product).kind === 'global' && soldCurrencies.has(list.currencyCode);
        };

        const summaries = new Map<string, VariantBasePriceSummary[]>();
        const priced = new Set<string>();
        const addSummary = (productVariantId: ID, list: PriceList, price: number | null) => {
            const entryCount = entryCounts.get(key(productVariantId, list.currencyCode)) ?? 0;
            const summary: VariantBasePriceSummary = {
                currencyCode: list.currencyCode,
                price,
                pricesIncludeTax: list.pricesIncludeTax,
                priceListId: list.id,
                priceList: list,
                storeId: list.ownerStoreId,
                otherEntryCount: price == null ? entryCount : entryCount - 1,
            };
            const ofVariant = summaries.get(String(productVariantId));
            if (ofVariant) {
                ofVariant.push(summary);
            } else {
                summaries.set(String(productVariantId), [summary]);
            }
        };
        for (const variant of variants) {
            for (const { price, entry } of prices.get(String(variant.id)) ?? []) {
                const list = entry.priceList;
                if (applies(list, variant)) {
                    priced.add(key(variant.id, list.ownerStoreId ?? 'global', list.currencyCode));
                    addSummary(variant.id, list, price);
                }
            }
        }

        const missing = await this.findMissing(ctx, variants, marketsByStore, priced);
        const baseLists = await this.findBaseLists(ctx, missing);
        for (const { productVariantId, storeId, currencyCode } of missing) {
            const list = baseLists.get(key(storeId, currencyCode));
            if (list) {
                addSummary(productVariantId, list, null);
            }
        }
        for (const ofVariant of summaries.values()) {
            ofVariant.sort(compareSummaries);
        }
        return summaries;
    }

    private findVariants(ctx: RequestContext, productVariantIds: ID[]): Promise<ProductVariant[]> {
        return this.connection.getRepository(ctx, ProductVariant).find({
            where: { id: In(productVariantIds) },
            relations: { product: true },
            select: {
                id: true,
                productId: true,
                product: { id: true, ownerStoreId: true, ownerSellerId: true },
            },
            loadEagerRelations: false,
            withDeleted: true,
        });
    }

    /**
     * The number of entries of each variant in each currency, in the lists that
     * `PriceListService.findEntriesOfVariant()` reads.
     */
    private async countEntries(ctx: RequestContext, productVariantIds: ID[]): Promise<Map<string, number>> {
        const qb = this.connection
            .getRepository(ctx, PriceListEntry)
            .createQueryBuilder('entry')
            .innerJoin('entry.priceList', 'list')
            .select('entry.productVariantId', 'productVariantId')
            .addSelect('list.currencyCode', 'currencyCode')
            .addSelect('COUNT(entry.id)', 'count')
            .where('entry.productVariantId IN (:...productVariantIds)', { productVariantIds })
            .groupBy('entry.productVariantId')
            .addGroupBy('list.currencyCode');
        const owners = getReadScope(ctx).owners;
        if (owners) {
            applyOwnerFilter(qb, owners, 'list');
        }
        const rows = await qb.getRawMany<{
            productVariantId: ID;
            currencyCode: CurrencyCode;
            count: string | number;
        }>();
        return new Map(rows.map(row => [key(row.productVariantId, row.currencyCode), Number(row.count)]));
    }

    /**
     * The Markets of the context's Store, or of every Store in a global context. A Seller sets its
     * prices for every Store it sells in, so a Seller context needs none.
     */
    private async findMarketsByStore(ctx: RequestContext): Promise<Map<string, Market[]>> {
        const byStore = new Map<string, Market[]>();
        if (ctx.isSellerContext) {
            return byStore;
        }
        const markets = await this.connection.getRepository(ctx, Market).find({
            where: ctx.isGlobal ? {} : { storeId: ctx.storeId },
            select: { id: true, storeId: true, currencyCode: true },
            loadEagerRelations: false,
        });
        for (const market of markets) {
            const ofStore = byStore.get(String(market.storeId));
            if (ofStore) {
                ofStore.push(market);
            } else {
                byStore.set(String(market.storeId), [market]);
            }
        }
        return byStore;
    }

    /**
     * The base prices which are missing: for each Store of which the variant is a member through the
     * shop, each currency which a Market of the Store sells the variant in, unless `priced` has the
     * price of the Store or the global default.
     */
    private async findMissing(
        ctx: RequestContext,
        variants: ProductVariant[],
        marketsByStore: Map<string, Market[]>,
        priced: Set<string>,
    ): Promise<MissingBasePrice[]> {
        if (!marketsByStore.size) {
            return [];
        }
        const [storeIdsByVariant, isExcluded] = await Promise.all([
            this.storeAssignmentService.getStoreIdsOfMembers(
                ctx,
                ProductVariant,
                variants.map(v => v.id),
                ctx.isGlobal ? undefined : [ctx.storeId],
                { sellerOffers: false },
            ),
            this.findMarketExclusions(ctx, variants),
        ]);
        const missing: MissingBasePrice[] = [];
        for (const variant of variants) {
            for (const storeId of storeIdsByVariant.get(String(variant.id)) ?? []) {
                const markets = marketsByStore.get(storeId) ?? [];
                const sellingMarkets = markets.filter(market => !isExcluded(market, variant));
                for (const currencyCode of unique(sellingMarkets.map(m => m.currencyCode))) {
                    if (
                        !priced.has(key(variant.id, storeId, currencyCode)) &&
                        !priced.has(key(variant.id, 'global', currencyCode))
                    ) {
                        missing.push({ productVariantId: variant.id, storeId, currencyCode });
                    }
                }
            }
        }
        return missing;
    }

    /**
     * Reads which Markets exclude the variants. The assortment list of a Market excludes the Products
     * and the variants which it names.
     */
    private async findMarketExclusions(ctx: RequestContext, variants: ProductVariant[]) {
        const manager = this.connection.getRepository(ctx, Market).manager;
        const findLinks = async (property: CatalogLinkProperty, targetIds: ID[]) => {
            const { table, ownerColumn, targetColumn } = getJunction(manager, Market, property);
            const rows = await manager
                .createQueryBuilder()
                .select(`link.${ownerColumn}`, 'marketId')
                .addSelect(`link.${targetColumn}`, 'targetId')
                .from(table, 'link')
                .where(`link.${targetColumn} IN (:...targetIds)`, { targetIds })
                .getRawMany<{ marketId: ID; targetId: ID }>();
            return new Set(rows.map(row => key(row.marketId, row.targetId)));
        };
        const [productProperty, variantProperty] = ASSORTMENT_LINKS;
        const [productLinks, variantLinks] = await Promise.all([
            findLinks(productProperty, unique(variants.map(v => v.productId))),
            findLinks(
                variantProperty,
                variants.map(v => v.id),
            ),
        ]);
        return (market: Market, variant: ProductVariant) =>
            productLinks.has(key(market.id, variant.productId)) ||
            variantLinks.has(key(market.id, variant.id));
    }

    /** The base lists in which the missing prices would be set, by Store and currency. */
    private async findBaseLists(
        ctx: RequestContext,
        missing: MissingBasePrice[],
    ): Promise<Map<string, PriceList>> {
        const storeIds = unique(missing.map(m => m.storeId));
        const currencyCodes = unique(missing.map(m => m.currencyCode));
        const lists = await Promise.all(
            chunk(storeIds, IN_LIST_CHUNK_SIZE).map(storeIdChunk =>
                this.connection.getRepository(ctx, PriceList).find({
                    where: {
                        isBase: true,
                        ownerStoreId: In(storeIdChunk),
                        ownerSellerId: IsNull(),
                        currencyCode: In(currencyCodes),
                    },
                }),
            ),
        );
        return new Map(lists.flat().map(list => [key(list.ownerStoreId as ID, list.currencyCode), list]));
    }
}

function compareSummaries(a: VariantBasePriceSummary, b: VariantBasePriceSummary): number {
    if (a.currencyCode !== b.currencyCode) {
        return a.currencyCode < b.currencyCode ? -1 : 1;
    }
    return Number(a.storeId != null) - Number(b.storeId != null) || compareIds(a.priceListId, b.priceListId);
}

function key(...parts: ID[]): string {
    return parts.map(String).join(':');
}
