import { Inject, Injectable } from '@nestjs/common';
import { JobState, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Observable } from 'rxjs';
import {
    Brackets,
    FindManyOptions,
    FindOptionsWhere,
    In,
    IsNull,
    LessThan,
    Not,
    ObjectLiteral,
    SelectQueryBuilder,
} from 'typeorm';

import { RequestContextScope, SerializedRequestContext } from '../../../api/common/request-context';
import { AsyncQueue } from '../../../common/async-queue';
import { InternalServerError } from '../../../common/error/errors';
import { Translatable, Translation } from '../../../common/types/locale-types';
import { asyncObservable, idsAreEqual } from '../../../common/utils';
import { ProductVariantOffer } from '../../../config/catalog/offer-selection-strategy';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Asset } from '../../../entity/asset/asset.entity';
import { Channel } from '../../../entity/channel/channel.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { Job } from '../../../job-queue/job';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { variantOfferedInStoreCondition } from '../../../service/helpers/channel-assignment/store-catalog-membership';
import {
    catalogGateFailsCondition,
    findCatalogGates,
} from '../../../service/helpers/channel-enabled-checker/catalog-gates';
import { isEnabledInChannel } from '../../../service/helpers/channel-enabled-checker/channel-enabled-checker';
import { ProductPriceApplicator } from '../../../service/helpers/product-price-applicator/product-price-applicator';
import { RequestContextService } from '../../../service/helpers/request-context/request-context.service';
import { ChannelService } from '../../../service/services/channel.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { PLUGIN_INIT_OPTIONS } from '../constants';
import { SearchItemCollection } from '../entities/search-item-collection.entity';
import { SearchItemFacet } from '../entities/search-item-facet.entity';
import { SearchItem } from '../entities/search-item.entity';
import { SearchPrice } from '../entities/search-price.entity';
import {
    DefaultSearchPluginInitOptions,
    ReindexMessageResponse,
    UpdateAssetMessageData,
    UpdateIndexQueueJobData,
    UpdateScopeMessageData,
} from '../types';

import { dedupeByKey, SYNTHETIC_VARIANT_ID } from './index-item-utils';
import { MutableRequestContext } from './mutable-request-context';
import { resolveMarketSelection, SearchVariantSelection } from './search-index-scope';
import { POSTGRES_MAX_INDEXED_TEXT_BYTES, truncateToUtf8Bytes } from './truncate-to-utf8-bytes';

export const BATCH_SIZE = 1000;
export const productRelations = ['translations', 'featuredAsset', 'facetValues', 'facetValues.facet'];
export const variantRelations = [
    'translations',
    'taxCategory',
    'featuredAsset',
    'facetValues',
    'facetValues.facet',
    'collections',
];
export const workerLoggerCtx = 'DefaultSearchPlugin Worker';

/** The rows of the index which one write replaces */
interface IndexRows {
    items: SearchItem[];
    facets: SearchItemFacet[];
    collections: SearchItemCollection[];
    prices: SearchPrice[];
}

/**
 * Which rows a write replaces: the text rows, and the price rows in every Store of which the
 * variants are a member, or only in the given Stores and Markets.
 */
interface IndexWrite {
    text?: boolean;
    prices?: { storeIds?: ID[]; marketIds?: ID[] };
}

/** The Store-specific status of the variants of a batch, keyed by Store id */
interface ListedInStores {
    listedProducts: Map<string, Set<string>>;
    listedVariants: Map<string, Set<string>>;
}

/** An IN list stays well within the bound-parameter limits of all supported drivers */
const ID_CHUNK_SIZE = 500;
/** About 25 parameters per row: 500 rows per statement stay within SQLite's 32766 */
const UPSERT_CHUNK_SIZE = 500;

@Injectable()
export class IndexerController {
    private queue = new AsyncQueue('search-index');

    constructor(
        private connection: TransactionalConnection,
        private productPriceApplicator: ProductPriceApplicator,
        private configService: ConfigService,
        private productVariantService: ProductVariantService,
        private channelAssignmentService: ChannelAssignmentService,
        private requestContextService: RequestContextService,
        private channelService: ChannelService,
        @Inject(PLUGIN_INIT_OPTIONS) private options: DefaultSearchPluginInitOptions,
    ) {}

    /**
     * Rebuilds the index of the job's Store: the text of its members and their prices in the
     * Store's Markets. In a global context it rebuilds the whole index, including the text of the
     * Products which no Store has, such as a Seller's own. The rows are upserted and stamped, then
     * the rows of the scope which the run did not write are deleted, so the index is never empty
     * while it runs, and an edit indexed meanwhile, which stamps a later time, survives.
     */
    reindex(job: Job<UpdateIndexQueueJobData>): Observable<ReindexMessageResponse> {
        const { ctx: rawContext } = job.data;
        return asyncObservable(async observer => {
            const ctx = await this.deserializeContext(rawContext);
            const storeId = ctx.isGlobal ? undefined : String(ctx.storeId);
            return this.rebuild(ctx, storeId, {
                isCancelled: () => job.state === JobState.CANCELLED,
                progress: response => observer.next(response),
            });
        });
    }

    /**
     * Writes the rows which the scope names (see {@link SearchIndexScope}): deleted rows first, then
     * full Store rebuilds, text rows, and price rows per Market.
     */
    async updateScope(data: UpdateScopeMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        const { scope } = data;
        await this.deleteSelection(ctx, scope.deleted);
        for (const ids of chunk(scope.deletedMarketIds, ID_CHUNK_SIZE)) {
            await this.queue.push(() =>
                this.connection.getRepository(ctx, SearchPrice).delete({ marketId: In(ids) }),
            );
        }
        // One Store which fails to rebuild does not stop the others, nor the rest of the scope
        const rebuilt = new Set<string>();
        for (const storeId of scope.stores.map(String)) {
            try {
                await this.rebuild(ctx, storeId);
            } catch (e) {
                Logger.error(
                    `Could not rebuild the search index of Store ${storeId}: ${e instanceof Error ? e.message : String(e)}`,
                    workerLoggerCtx,
                    e instanceof Error ? e.stack : undefined,
                );
            }
            rebuilt.add(storeId);
        }
        // A Product without variants is written once per job, whichever parts of the scope select it
        const productsWritten = new Set<string>();
        await this.forSelection(
            ctx,
            scope.text,
            variants => this.saveVariants(ctx, variants, { text: true }),
            productsWritten,
        );
        await this.forSelection(
            ctx,
            scope.memberPrices,
            variants => this.saveVariants(ctx, variants, { prices: {} }),
            productsWritten,
        );
        const marketGroups = new Map<
            string,
            { selection: SearchVariantSelection; storeIds: Set<string>; marketIds: ID[] }
        >();
        for (let i = 0; i < scope.markets.length; i++) {
            const market = scope.markets[i];
            const storeId = String(market.storeId);
            if (rebuilt.has(storeId)) {
                continue;
            }
            const selection = resolveMarketSelection(scope, market);
            if (selection === 'all') {
                await this.rebuildMarket(ctx, storeId, market.marketId);
            } else {
                const groupKey =
                    typeof market.variants === 'number' ? `sel:${market.variants}` : `inline:${i}`;
                const group = marketGroups.get(groupKey) ?? {
                    selection,
                    storeIds: new Set<string>(),
                    marketIds: [] as ID[],
                };
                group.storeIds.add(storeId);
                group.marketIds.push(market.marketId);
                marketGroups.set(groupKey, group);
            }
        }
        for (const group of marketGroups.values()) {
            const storeIds = [...group.storeIds];
            const marketIds = group.marketIds;
            await this.forSelection(
                ctx,
                group.selection,
                variants =>
                    this.saveVariants(ctx, variants, {
                        prices: { storeIds, marketIds },
                    }),
                productsWritten,
            );
        }
        return true;
    }

    async updateAsset(data: UpdateAssetMessageData): Promise<boolean> {
        const id = data.asset.id;
        const ctx = await this.deserializeContext(data.ctx);
        const point = data.asset.focalPoint;
        const focalPoint = point && point.x && point.y ? point : null;
        const repository = this.connection.getRepository(ctx, SearchItem);
        await repository.update({ productAssetId: id }, { productPreviewFocalPoint: focalPoint });
        await repository.update(
            { productVariantAssetId: id },
            { productVariantPreviewFocalPoint: focalPoint },
        );
        return true;
    }

    async deleteAsset(data: UpdateAssetMessageData): Promise<boolean> {
        const id = data.asset.id;
        const ctx = await this.deserializeContext(data.ctx);
        const repository = this.connection.getRepository(ctx, SearchItem);
        await repository.update(
            { productAssetId: id },
            { productAssetId: null, productAssetOwnerStoreId: null, productAssetOwnerSellerId: null },
        );
        await repository.update(
            { productVariantAssetId: id },
            {
                productVariantAssetId: null,
                productVariantAssetOwnerStoreId: null,
                productVariantAssetOwnerSellerId: null,
            },
        );
        return true;
    }

    /**
     * The worker's context, with the full Store, Market and SalesChannel rows. The job data holds
     * only their ids and scalar columns.
     */
    private deserializeContext(raw: SerializedRequestContext): Promise<MutableRequestContext> {
        return this.requestContextService.deserialize(raw, MutableRequestContext);
    }

    /**
     * Rebuilds the index of the Store, or in a global context, `storeId` undefined, the whole index.
     * See {@link reindex}.
     */
    private async rebuild(
        ctx: MutableRequestContext,
        storeId: string | undefined,
        options: { isCancelled?: () => boolean; progress?: (response: ReindexMessageResponse) => void } = {},
    ): Promise<ReindexMessageResponse> {
        const timeStart = Date.now();
        const runStart = new Date();
        const count = await this.variantsQueryBuilder(ctx, { storeId }).getCount();
        Logger.verbose(
            `Reindexing ${count} variants ${storeId != null ? `of the Store ${storeId}` : 'of all Stores'}`,
            workerLoggerCtx,
        );
        const batches = Math.ceil(count / BATCH_SIZE);
        for (let i = 0; i < batches; i++) {
            if (options.isCancelled?.()) {
                throw new Error('reindex job was cancelled');
            }
            Logger.verbose(`Processing batch ${i + 1} of ${batches}`, workerLoggerCtx);
            const variants = await this.getVariants(ctx, { storeId, take: BATCH_SIZE, skip: i * BATCH_SIZE });
            // A Store's rebuild writes the text of its members, and their prices in its own Markets
            await this.saveVariants(ctx, variants, {
                text: true,
                prices: storeId != null ? { storeIds: [storeId] } : {},
            });
            options.progress?.({
                total: count,
                completed: Math.min((i + 1) * BATCH_SIZE, count),
                duration: +new Date() - timeStart,
            });
        }
        for (const product of await this.getProductsWithoutVariants(ctx, storeId)) {
            await this.saveSyntheticVariant(ctx, product);
        }
        await this.queue.push(() => this.sweep(ctx, runStart, storeId));
        Logger.verbose('Completed reindexing', workerLoggerCtx);
        return { total: count, completed: count, duration: +new Date() - timeStart };
    }

    /**
     * Rewrites the price rows of every member of the Store in one of its Markets, as for a new
     * Market, and deletes the Market's rows which the run did not write.
     */
    private async rebuildMarket(ctx: MutableRequestContext, storeId: string, marketId: ID) {
        const runStart = new Date();
        const count = await this.variantsQueryBuilder(ctx, { storeId }).getCount();
        for (let skip = 0; skip < count; skip += BATCH_SIZE) {
            const variants = await this.getVariants(ctx, { storeId, take: BATCH_SIZE, skip });
            await this.saveVariants(ctx, variants, {
                prices: { storeIds: [storeId], marketIds: [marketId] },
            });
        }
        for (const product of await this.getProductsWithoutVariants(ctx, storeId)) {
            await this.saveSyntheticVariant(ctx, product);
        }
        await this.queue.push(() =>
            this.connection
                .getRepository(ctx, SearchPrice)
                .delete({ marketId, indexedAt: LessThan(runStart) }),
        );
    }

    /**
     * Calls `fn` with the live variants of the selection, in batches. A selected Product without
     * variants gets its rows written as a Product alone, unless it is in `productsWritten`, to which
     * it is added.
     */
    private async forSelection(
        ctx: MutableRequestContext,
        selection: SearchVariantSelection,
        fn: (variants: ProductVariant[]) => Promise<void>,
        productsWritten: Set<string>,
    ) {
        const ids = new Set<string>();
        for (const productIds of chunk(selection.productIds, ID_CHUNK_SIZE)) {
            const rows = await this.variantsQueryBuilder(ctx, { productIds })
                .select('productvariant.id', 'id')
                .getRawMany<{ id: ID }>();
            rows.forEach(row => ids.add(String(row.id)));
        }
        for (const priceListIds of chunk(selection.priceListIds ?? [], ID_CHUNK_SIZE)) {
            const rows = await this.connection
                .getRepository(ctx, PriceListEntry)
                .createQueryBuilder('entry')
                .select('entry.productVariantId', 'id')
                .distinct(true)
                .where('entry.priceListId IN (:...priceListIds)', { priceListIds })
                .getRawMany<{ id: ID }>();
            rows.forEach(row => ids.add(String(row.id)));
        }
        selection.variantIds.forEach(id => ids.add(String(id)));
        for (const batch of chunk([...ids], BATCH_SIZE)) {
            await fn(await this.getVariants(ctx, { productVariantIds: batch }));
        }
        const unwritten = selection.productIds.filter(id => !productsWritten.has(String(id)));
        unwritten.forEach(id => productsWritten.add(String(id)));
        for (const productIds of chunk(unwritten, ID_CHUNK_SIZE)) {
            for (const product of await this.getProductsWithoutVariants(ctx, undefined, productIds)) {
                await this.saveSyntheticVariant(ctx, product);
            }
        }
    }

    /** Deletes every row of the selected Products and variants */
    private async deleteSelection(ctx: MutableRequestContext, selection: SearchVariantSelection) {
        for (const ids of chunk(selection.productIds, ID_CHUNK_SIZE)) {
            await this.queue.push(() => this.deleteRows(ctx, { productId: In(ids) }));
        }
        for (const ids of chunk(selection.variantIds, ID_CHUNK_SIZE)) {
            await this.queue.push(() => this.deleteRows(ctx, { productVariantId: In(ids) }));
        }
    }

    private async loadChannel(ctx: MutableRequestContext, channelId: ID): Promise<Channel> {
        return await this.connection.getRepository(ctx, Channel).findOneOrFail({ where: { id: channelId } });
    }

    /**
     * The variants which are not deleted, of Products which are not deleted. With a `storeId`,
     * only those indexed in the Store: its members, with or without a Listing, and the variants
     * with an `APPROVED` Seller Listing there.
     */
    private variantsQueryBuilder(
        ctx: MutableRequestContext,
        options: { storeId?: ID; productIds?: ID[]; productVariantIds?: ID[] },
        findOptions: FindManyOptions<ProductVariant> = {},
    ): SelectQueryBuilder<ProductVariant> {
        const where: FindOptionsWhere<ProductVariant> = {
            deletedAt: IsNull(),
            product: { deletedAt: IsNull() },
        };
        if (options.productIds) {
            where.productId = In(options.productIds);
        }
        if (options.productVariantIds) {
            where.id = In(options.productVariantIds);
        }
        const qb = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('productvariant')
            .setFindOptions({ ...findOptions, loadEagerRelations: false, where });
        if (options.storeId != null) {
            // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
            qb.andWhere(variantOfferedInStoreCondition(qb, 'productvariant', options.storeId));
        }
        return qb;
    }

    private async getVariants(
        ctx: MutableRequestContext,
        options: { storeId?: ID; productVariantIds?: ID[]; take?: number; skip?: number },
    ): Promise<ProductVariant[]> {
        if (options.productVariantIds && !options.productVariantIds.length) {
            return [];
        }
        if (options.productVariantIds && options.productVariantIds.length > ID_CHUNK_SIZE) {
            const results: ProductVariant[] = [];
            for (const ids of chunk(options.productVariantIds, ID_CHUNK_SIZE)) {
                results.push(...(await this.getVariants(ctx, { ...options, productVariantIds: ids })));
            }
            return results;
        }
        return this.variantsQueryBuilder(ctx, options, {
            relations: findOptionsArrayToObject<ProductVariant>(variantRelations),
            take: options.take,
            skip: options.skip,
            // Ordering makes the take/skip pagination deterministic, otherwise variants
            // can be repeated or skipped across batches when the catalog is concurrently
            // modified during a reindex.
            order: { id: 'ASC' },
            relationLoadStrategy: 'query',
        }).getMany();
    }

    /**
     * The Products without variants which are not deleted, the Store's members only with a
     * `storeId`, and only the given Products with `productIds`
     */
    private async getProductsWithoutVariants(
        ctx: MutableRequestContext,
        storeId?: ID,
        productIds?: ID[],
    ): Promise<Product[]> {
        if (productIds && !productIds.length) {
            return [];
        }
        const qb = this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder('product')
            .select('product.id', 'id')
            .where('product.deletedAt IS NULL')
            .andWhere(
                `NOT EXISTS (SELECT 1 FROM ${this.tableName(ProductVariant)} pv WHERE pv.${this.escape(
                    'productId',
                )} = product.id AND pv.${this.escape('deletedAt')} IS NULL)`,
            );
        if (productIds) {
            qb.andWhere('product.id IN (:...withoutVariantsProductIds)', {
                withoutVariantsProductIds: productIds,
            });
        }
        if (storeId != null) {
            // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
            qb.andWhere(
                this.channelAssignmentService.storeCatalogConditionOrThrow(
                    qb,
                    Product,
                    'product',
                    storeId,
                    'member',
                ),
            );
        }
        const ids = (await qb.getRawMany<{ id: ID }>()).map(row => row.id);
        return ids.length ? this.loadProducts(ctx, ids) : [];
    }

    private async loadProducts(ctx: MutableRequestContext, productIds: ID[]): Promise<Product[]> {
        const products: Product[] = [];
        for (const ids of chunk(productIds, ID_CHUNK_SIZE)) {
            products.push(
                ...(await this.connection.getRepository(ctx, Product).find({
                    loadEagerRelations: false,
                    relations: findOptionsArrayToObject<Product>(productRelations),
                    relationLoadStrategy: 'query',
                    where: { id: In(ids) },
                })),
            );
        }
        return products;
    }

    /**
     * The Stores in which each variant is indexed, keyed by variant id: those of which it is a member,
     * with or without a Listing, and those in which a Seller has an `APPROVED` Listing of it. A
     * Seller sells in a Store through its Listing alone, also a variant the shop does not list.
     */
    private async getIndexedStoreIds(ctx: MutableRequestContext, variantIds: ID[]) {
        const storeIdsOf = await this.channelAssignmentService.getStoreIdsOfMembers(
            ctx,
            ProductVariant,
            variantIds,
        );
        for (const ids of chunk(variantIds, ID_CHUNK_SIZE)) {
            const sellerListings = await this.connection.getRepository(ctx, Listing).find({
                select: { productVariantId: true, storeId: true },
                where: {
                    productVariantId: In(ids),
                    sellerId: Not(IsNull()),
                    status: ListingStatus.APPROVED,
                },
            });
            for (const { productVariantId, storeId } of sellerListings) {
                const key = String(productVariantId);
                storeIdsOf.set(key, unique([...(storeIdsOf.get(key) ?? []), String(storeId)]));
            }
        }
        return storeIdsOf;
    }

    /**
     * The Products and variants which each Store lists, keyed by Store id. A Product is listed when
     * it is offered there (see `StoreCatalogCondition`): by the shop, or by a Seller's `APPROVED`
     * Listing of one of its variants, so that the Sellers' offers are on sale where the shop does
     * not sell the Product. The shop's own offer still needs its variant's Listing.
     */
    private async getListedInStores(
        ctx: MutableRequestContext,
        productIds: ID[],
        variantIds: ID[],
        storeIds: string[],
    ): Promise<ListedInStores> {
        const listed = await Promise.all(
            storeIds.map(storeId =>
                Promise.all([
                    this.channelAssignmentService.getIdsListedInStore(
                        ctx,
                        Product,
                        productIds,
                        storeId,
                        'offered',
                    ),
                    this.channelAssignmentService.getIdsListedInStore(
                        ctx,
                        ProductVariant,
                        variantIds,
                        storeId,
                    ),
                ]),
            ),
        );
        return {
            listedProducts: new Map(storeIds.map((id, i) => [id, listed[i][0]])),
            listedVariants: new Map(storeIds.map((id, i) => [id, listed[i][1]])),
        };
    }

    /**
     * Writes the rows of the variants: with `text`, their text once per language and their
     * FacetValues and Collections; with `prices`, a price row for each Market of each Store of which
     * they are a member, narrowed to the given Stores and Markets.
     */
    private async saveVariants(ctx: MutableRequestContext, variants: ProductVariant[], write: IndexWrite) {
        if (!variants.length) {
            return;
        }
        const productIds = unique(variants.map(v => v.productId));
        const products = new Map(
            (await this.loadProducts(ctx, productIds)).map(product => [String(product.id), product]),
        );
        const rows: IndexRows = { items: [], facets: [], collections: [], prices: [] };
        if (write.text) {
            for (const variant of variants) {
                const product = products.get(String(variant.productId));
                if (!product) {
                    throw new Error('Product not found for variant!');
                }
                this.addTextRows(rows, product, variant);
            }
        }
        if (write.prices) {
            const storeIdsOf = await this.getIndexedStoreIds(
                ctx,
                variants.map(v => v.id),
            );
            const only = write.prices.storeIds?.map(String);
            const storeIds = unique([...storeIdsOf.values()].flat()).filter(id => !only || only.includes(id));
            const listed = await this.getListedInStores(
                ctx,
                productIds,
                variants.map(v => v.id),
                storeIds,
            );
            await this.forEachMarket(
                ctx,
                storeIds,
                async (storeId, market) => {
                    const members = variants.filter(v => storeIdsOf.get(String(v.id))?.includes(storeId));
                    rows.prices.push(
                        ...(await this.getPriceRows(ctx, storeId, market, members, products, listed)),
                    );
                },
                write.prices.marketIds,
            );
        }

        await this.queue.push(() =>
            this.writeRows(ctx, rows, write, {
                productVariantIds: variants.map(v => v.id),
                productIds,
            }),
        );
    }

    /**
     * A Product without variants gets one row per language with a `productVariantId` of 0, and a
     * disabled price row without price in each Market of its Stores, so that the Admin API finds it.
     */
    private async saveSyntheticVariant(ctx: MutableRequestContext, product: Product) {
        const rows: IndexRows = { items: [], facets: [], collections: [], prices: [] };
        this.addTextRows(rows, product, undefined);
        const storeIds = (
            await this.channelAssignmentService.getStoreIdsOfMembers(ctx, Product, [product.id])
        ).get(String(product.id));
        await this.forEachMarket(ctx, storeIds ?? [], async (storeId, market) => {
            rows.prices.push(
                new SearchPrice({
                    marketId: market.id,
                    productId: product.id,
                    productVariantId: SYNTHETIC_VARIANT_ID,
                    storeId,
                    enabled: false,
                    currencyCode: market.currencyCode,
                    price: null,
                    priceWithTax: null,
                    minPrice: null,
                    maxPrice: null,
                    minPriceWithTax: null,
                    maxPriceWithTax: null,
                    sellerId: null,
                    inStock: false,
                }),
            );
        });
        await this.queue.push(() =>
            this.writeRows(
                ctx,
                rows,
                { text: true, prices: {} },
                { productIds: [product.id], synthetic: true },
            ),
        );
    }

    /**
     * Calls `fn` for each Market of each Store, with the context switched to the Store, its
     * SalesChannel and the Market. The context is switched back afterwards. A Market without an
     * active tax zone is skipped with a warning, as its prices cannot be resolved.
     */
    private async forEachMarket(
        ctx: MutableRequestContext,
        storeIds: string[],
        fn: (storeId: string, market: Market) => Promise<void>,
        marketIds?: ID[],
    ) {
        const originalChannel = ctx.channel;
        const originalScope = { store: ctx.store, market: ctx.market, salesChannel: ctx.salesChannel };
        try {
            for (const storeId of storeIds) {
                // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
                const channel = await this.loadChannel(ctx, storeId);
                const scope = await this.scopeOfChannel(ctx, channel);
                const markets = (await this.channelService.getStoreMarkets(ctx, storeId)).filter(
                    market => !marketIds || marketIds.some(id => idsAreEqual(id, market.id)),
                );
                for (const market of markets) {
                    ctx.setChannel(channel, { ...scope, market });
                    try {
                        await fn(storeId, market);
                    } catch (e) {
                        // One Market which cannot be priced does not stop the others
                        if (!(e instanceof InternalServerError) || e.message !== 'error.no-active-tax-zone') {
                            throw e;
                        }
                        Logger.warn(
                            `Market ${market.code} (${String(market.id)}) has no active tax zone, so its search index prices are not updated`,
                            workerLoggerCtx,
                        );
                    }
                }
            }
        } finally {
            ctx.setChannel(originalChannel, originalScope);
        }
    }

    private async scopeOfChannel(ctx: MutableRequestContext, channel: Channel): Promise<RequestContextScope> {
        // Each row belongs to the Channel's Store, also when the job runs in a global context
        // without one
        const channelCtx = await this.requestContextService.forChannel(ctx, channel, { withStore: true });
        return { store: channelCtx.store, market: channelCtx.market, salesChannel: channelCtx.salesChannel };
    }

    private addTextRows(rows: IndexRows, product: Product, variant: ProductVariant | undefined) {
        const productVariantId = variant?.id ?? SYNTHETIC_VARIANT_ID;
        // Every language of a translation, and the default language, which is the fallback of a
        // language without one
        const languageCodes = unique([
            ...product.translations.map(t => t.languageCode),
            ...(variant?.translations.map(t => t.languageCode) ?? []),
            this.configService.defaultLanguageCode,
        ]);
        const productAsset = product.featuredAsset as Asset | undefined;
        const variantAsset = variant?.featuredAsset;
        for (const languageCode of languageCodes) {
            const productTranslation = this.getTranslation(product, languageCode);
            const variantTranslation = variant ? this.getTranslation(variant, languageCode) : undefined;
            rows.items.push(
                new SearchItem({
                    productId: product.id,
                    productVariantId,
                    languageCode,
                    ownerStoreId: product.ownerStoreId ?? null,
                    ownerSellerId: product.ownerSellerId ?? null,
                    enabled: variant ? product.enabled && variant.enabled : false,
                    sku: variant?.sku ?? '',
                    slug: productTranslation?.slug ?? '',
                    productName: this.constrainIndexedText(productTranslation?.name ?? ''),
                    description: this.constrainIndexedText(productTranslation?.description ?? ''),
                    productVariantName: this.constrainIndexedText(
                        variant ? (variantTranslation?.name ?? '') : (productTranslation?.name ?? ''),
                    ),
                    productAssetId: productAsset?.id ?? null,
                    productAssetOwnerStoreId: productAsset?.ownerStoreId ?? null,
                    productAssetOwnerSellerId: productAsset?.ownerSellerId ?? null,
                    productPreview: productAsset?.preview ?? '',
                    productPreviewFocalPoint: productAsset?.focalPoint ?? null,
                    productVariantAssetId: variantAsset?.id ?? null,
                    productVariantAssetOwnerStoreId: variantAsset?.ownerStoreId ?? null,
                    productVariantAssetOwnerSellerId: variantAsset?.ownerSellerId ?? null,
                    productVariantPreview: variantAsset?.preview ?? '',
                    productVariantPreviewFocalPoint: variantAsset?.focalPoint ?? null,
                }),
            );
        }
        const facetValues: FacetValue[] = [...(variant?.facetValues ?? []), ...(product.facetValues ?? [])];
        for (const facetValue of facetValues) {
            rows.facets.push(
                new SearchItemFacet({
                    productId: product.id,
                    productVariantId,
                    facetValueId: facetValue.id,
                    facetId: facetValue.facet?.id ?? facetValue.facetId,
                }),
            );
        }
        for (const collection of variant?.collections ?? []) {
            rows.collections.push(
                new SearchItemCollection({
                    productId: product.id,
                    productVariantId,
                    collectionId: collection.id,
                }),
            );
        }
    }

    /**
     * The price rows of the variants in the Market of the context. The price is the buy box: the
     * default offer, which the configured OfferSelectionStrategy selects with no buyer among the
     * shop's offer, if the Store sells the variant itself, and the offers of the Sellers with an
     * `APPROVED` Listing. Tax is that of the Market's default tax zone, as for any price without
     * an Order.
     */
    private async getPriceRows(
        ctx: MutableRequestContext,
        storeId: string,
        market: Market,
        variants: ProductVariant[],
        products: Map<string, Product>,
        { listedProducts, listedVariants }: ListedInStores,
    ): Promise<SearchPrice[]> {
        if (!variants.length) {
            return [];
        }
        await this.productPriceApplicator.preloadChannelPrices(ctx, variants);
        const excluded = await this.getExcludedInMarket(ctx, variants);
        const { offerSelectionStrategy } = this.configService.catalogOptions;
        return Promise.all(
            variants.map(async variant => {
                const product = products.get(String(variant.productId)) as Product;
                const productListed = !!listedProducts.get(storeId)?.has(String(product.id));
                const shopSells =
                    product.enabled &&
                    productListed &&
                    isEnabledInChannel(variant.enabled, listedVariants.get(storeId)?.has(String(variant.id)));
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
                const priced = offers.filter(offer => offer.price != null && offer.priceWithTax != null);
                const isExcluded = excluded.has(String(variant.id));
                const enabled = productListed && (shopSells || 0 < sellers.length) && !isExcluded;
                return new SearchPrice({
                    marketId: market.id,
                    productId: variant.productId,
                    productVariantId: variant.id,
                    storeId,
                    enabled,
                    currencyCode: market.currencyCode,
                    price: shown?.price ?? null,
                    priceWithTax: shown?.priceWithTax ?? null,
                    minPrice: minOf(priced.map(o => o.price as number)),
                    maxPrice: maxOf(priced.map(o => o.price as number)),
                    minPriceWithTax: minOf(priced.map(o => o.priceWithTax as number)),
                    maxPriceWithTax: maxOf(priced.map(o => o.priceWithTax as number)),
                    sellerId: shown?.sellerId ?? null,
                    inStock: 0 < (shown ?? shop).saleableStock,
                    // Without a buy box, no offer has a price which can be bought
                    notPurchasableReason: enabled
                        ? buyBox
                            ? (buyBox.purchasable.reason ?? null)
                            : 'PRICE_MISSING'
                        : isExcluded
                          ? 'MARKET_EXCLUDED'
                          : 'NOT_LISTED',
                });
            }),
        );
    }

    /**
     * The offers of the variant in the Market of the context, without buyer: the shop's, whether or
     * not the Store sells the variant itself, and those of the Sellers with an `APPROVED` Listing in
     * the Store.
     */
    private async getOffers(
        ctx: MutableRequestContext,
        variant: ProductVariant,
    ): Promise<{ shop: ProductVariantOffer; sellers: ProductVariantOffer[] }> {
        const catalogOffers = await this.productPriceApplicator.getCatalogOffers(ctx, variant);
        await this.productPriceApplicator.applyChannelPriceAndTax(variant, ctx);
        const shop = this.toOffer(
            variant,
            null,
            null,
            await this.productVariantService.getSaleableStockLevel(ctx, variant),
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

    /** The ids of the variants which the Market of the context excludes, or whose Product it excludes */
    private async getExcludedInMarket(
        ctx: MutableRequestContext,
        variants: ProductVariant[],
    ): Promise<Set<string>> {
        const repository = this.connection.getRepository(ctx, ProductVariant);
        const gates = await findCatalogGates(repository.manager, ctx);
        if (gates.marketId == null) {
            return new Set();
        }
        const excluded = new Set<string>();
        for (const ids of chunk(
            variants.map(v => v.id),
            ID_CHUNK_SIZE,
        )) {
            const qb = repository
                .createQueryBuilder('variant')
                .select('variant.id', 'id')
                .where('variant.id IN (:...excludedVariantIds)', { excludedVariantIds: ids });
            const condition = catalogGateFailsCondition(qb, gates, 'variant', 'MARKET_EXCLUDED');
            if (!condition) {
                return excluded;
            }
            const rows = await qb.andWhere(condition).getRawMany<{ id: ID }>();
            rows.forEach(row => excluded.add(String(row.id)));
        }
        return excluded;
    }

    /**
     * Writes the rows, and deletes the rows of the same variants which this write did not stamp:
     * with `text`, languages without a translation any more; with `prices`, Markets and Stores which
     * no longer have the variant, within the Stores and Markets of the write. Upserts let concurrent
     * writes, such as a reindex racing an update job in another worker, converge on the latest state
     * rather than throw a duplicate-key error.
     * See https://github.com/vendurehq/vendure/issues/4805
     */
    private async writeRows(
        ctx: MutableRequestContext,
        rows: IndexRows,
        write: IndexWrite,
        scope: { productVariantIds?: ID[]; productIds: ID[]; synthetic?: boolean },
    ) {
        const items = dedupeByKey(rows.items, ['productId', 'productVariantId', 'languageCode']);
        const facets = dedupeByKey(rows.facets, ['productId', 'productVariantId', 'facetValueId']);
        const collections = dedupeByKey(rows.collections, ['productId', 'productVariantId', 'collectionId']);
        const prices = dedupeByKey(rows.prices, ['marketId', 'productId', 'productVariantId']);
        // Stamped here, in the write queue, so that the writes are stamped in the order they run and
        // a sweep deletes only the rows written before its run started
        const indexedAt = new Date();
        for (const row of [...items, ...prices]) {
            row.indexedAt = indexedAt;
        }
        const keys = scope.synthetic
            ? chunk(scope.productIds, ID_CHUNK_SIZE).map(ids => ({
                  productId: In(ids),
                  productVariantId: SYNTHETIC_VARIANT_ID,
              }))
            : chunk(scope.productVariantIds ?? [], ID_CHUNK_SIZE).map(ids => ({ productVariantId: In(ids) }));
        const priceScopes: Array<FindOptionsWhere<SearchPrice>> = write.prices?.marketIds
            ? chunk(write.prices.marketIds, ID_CHUNK_SIZE).map(ids => ({ marketId: In(ids) }))
            : write.prices?.storeIds
              ? chunk(write.prices.storeIds, ID_CHUNK_SIZE).map(ids => ({ storeId: In(ids) }))
              : [{}];

        if (write.text) {
            await this.upsert(ctx, SearchItem, items, ['productId', 'productVariantId', 'languageCode']);
            await this.updateTextVectors(ctx, keys);
        }
        if (write.prices) {
            await this.upsert(ctx, SearchPrice, prices, ['marketId', 'productId', 'productVariantId']);
        }
        for (const key of keys) {
            if (write.text) {
                await this.connection
                    .getRepository(ctx, SearchItem)
                    .delete({ ...key, indexedAt: LessThan(indexedAt) });
                await this.connection.getRepository(ctx, SearchItemFacet).delete(key);
                await this.connection.getRepository(ctx, SearchItemCollection).delete(key);
            }
            if (write.prices) {
                for (const priceScope of priceScopes) {
                    await this.connection
                        .getRepository(ctx, SearchPrice)
                        .delete({ ...key, ...priceScope, indexedAt: LessThan(indexedAt) });
                }
            }
        }
        if (write.text && !scope.synthetic && scope.productIds.length) {
            // A Product which gets its first variant loses the rows it had without variants
            for (const ids of chunk(scope.productIds, ID_CHUNK_SIZE)) {
                await this.deleteRows(ctx, { productId: In(ids), productVariantId: SYNTHETIC_VARIANT_ID });
            }
        }
        if (write.text) {
            await this.insertIgnore(ctx, SearchItemFacet, facets);
            await this.insertIgnore(ctx, SearchItemCollection, collections);
        }
    }

    private async upsert<T extends ObjectLiteral>(
        ctx: MutableRequestContext,
        entity: new () => T,
        rows: T[],
        conflictPaths: string[],
    ) {
        const repository = this.connection.getRepository(ctx, entity);
        for (const part of chunk(rows, UPSERT_CHUNK_SIZE)) {
            await repository.upsert(part, conflictPaths);
        }
    }

    /**
     * Inserts the rows of a child table, skipping a row which a concurrent write has inserted.
     */
    private async insertIgnore<T extends ObjectLiteral>(
        ctx: MutableRequestContext,
        entity: new () => T,
        rows: T[],
    ) {
        for (const part of chunk(rows, UPSERT_CHUNK_SIZE)) {
            await this.connection
                .getRepository(ctx, entity)
                .createQueryBuilder()
                .insert()
                .values(part)
                .orIgnore()
                .execute();
        }
    }

    /**
     * On Postgres, the text is searched through the `tsv` column, weighted as SKU, Product name,
     * variant name and description.
     */
    private async updateTextVectors(ctx: MutableRequestContext, keys: Array<FindOptionsWhere<SearchItem>>) {
        if (!this.isPostgres()) {
            return;
        }
        const e = (name: string) => this.escape(name);
        for (const key of keys) {
            const qb = this.connection
                .getRepository(ctx, SearchItem)
                .createQueryBuilder()
                .update()
                .set({
                    tsv: () =>
                        `setweight(to_tsvector(${e('sku')}), 'A') || setweight(to_tsvector(${e('productName')}), 'B') || ` +
                        `setweight(to_tsvector(${e('productVariantName')}), 'C') || setweight(to_tsvector(${e('description')}), 'D')`,
                } as any)
                .where(key);
            await qb.execute();
        }
    }

    /** Deletes the rows of all four tables which match the condition */
    private async deleteRows(ctx: MutableRequestContext, where: FindOptionsWhere<SearchItem>) {
        await this.connection.getRepository(ctx, SearchItem).delete(where);
        await this.connection.getRepository(ctx, SearchPrice).delete(where);
        await this.connection.getRepository(ctx, SearchItemFacet).delete(where);
        await this.connection.getRepository(ctx, SearchItemCollection).delete(where);
    }

    /**
     * Deletes the rows of a reindex's scope which it did not write: in a Store, its price rows;
     * in a global context, all rows, and the FacetValue and Collection rows of text rows which are
     * gone.
     */
    private async sweep(ctx: MutableRequestContext, runStart: Date, storeId?: ID) {
        const stale = LessThan(runStart);
        if (storeId != null) {
            await this.connection.getRepository(ctx, SearchPrice).delete({ storeId, indexedAt: stale });
            return;
        }
        await this.connection.getRepository(ctx, SearchItem).delete({ indexedAt: stale });
        await this.connection.getRepository(ctx, SearchPrice).delete({ indexedAt: stale });
        for (const entity of [SearchItemFacet, SearchItemCollection]) {
            await this.connection
                .getRepository(ctx, entity)
                .createQueryBuilder('child')
                .delete()
                .where(
                    new Brackets(qb =>
                        qb.where(
                            `NOT EXISTS (SELECT 1 FROM ${this.tableName(SearchItem)} si WHERE si.${this.escape(
                                'productId',
                            )} = ${this.tableName(entity)}.${this.escape('productId')} AND si.${this.escape(
                                'productVariantId',
                            )} = ${this.tableName(entity)}.${this.escape('productVariantId')})`,
                        ),
                    ),
                )
                .execute();
        }
    }

    private getTranslation<T extends Translatable>(
        translatable: T,
        languageCode: LanguageCode,
    ): Translation<T> | undefined {
        return (translatable.translations.find(t => t.languageCode === languageCode) ||
            translatable.translations.find(t => t.languageCode === this.configService.defaultLanguageCode) ||
            translatable.translations[0]) as unknown as Translation<T> | undefined;
    }

    private tableName(entity: new () => any): string {
        return this.escape(this.connection.rawConnection.getMetadata(entity).tableName);
    }

    private escape(name: string): string {
        return this.connection.rawConnection.driver.escape(name);
    }

    private isPostgres(): boolean {
        const { type } = this.connection.rawConnection.options;
        return type === 'postgres' || type === 'aurora-postgres' || type === 'cockroachdb';
    }

    /**
     * Prevent postgres errors from too-long indices
     * https://github.com/vendurehq/vendure/issues/745
     */
    private constrainIndexedText(text: string): string {
        return this.isPostgres() ? truncateToUtf8Bytes(text, POSTGRES_MAX_INDEXED_TEXT_BYTES) : text;
    }
}

function chunk<T>(values: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < values.length; i += size) {
        chunks.push(values.slice(i, i + size));
    }
    return chunks;
}

function minOf(values: number[]): number | null {
    return values.length ? Math.min(...values) : null;
}

function maxOf(values: number[]): number | null {
    return values.length ? Math.max(...values) : null;
}
