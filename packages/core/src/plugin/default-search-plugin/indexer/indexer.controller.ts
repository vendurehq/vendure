import { Inject, Injectable } from '@nestjs/common';
import { JobState, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { Observable } from 'rxjs';
import { Equal, FindManyOptions, FindOptionsWhere, In, IsNull } from 'typeorm';

import {
    RequestContext,
    RequestContextScope,
    SerializedRequestContext,
} from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { AsyncQueue } from '../../../common/async-queue';
import { Translatable, Translation } from '../../../common/types/locale-types';
import { asyncObservable } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Asset } from '../../../entity/asset/asset.entity';
import { Channel } from '../../../entity/channel/channel.entity';
import { Collection } from '../../../entity/collection/collection.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Market } from '../../../entity/market/market.entity';
import { Product } from '../../../entity/product/product.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Job } from '../../../job-queue/job';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { isEnabledInChannel } from '../../../service/helpers/channel-enabled-checker/channel-enabled-checker';
import { EntityHydrator } from '../../../service/helpers/entity-hydrator/entity-hydrator.service';
import { ProductPriceApplicator } from '../../../service/helpers/product-price-applicator/product-price-applicator';
import { RequestContextService } from '../../../service/helpers/request-context/request-context.service';
import { withoutPureSellerChannels } from '../../../service/helpers/store-mirror/seller-channel-record';
import { isVisibleInStore } from '../../../service/helpers/utils/owner-scope';
import { ChannelService } from '../../../service/services/channel.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { PLUGIN_INIT_OPTIONS } from '../constants';
import { SearchIndexItem } from '../entities/search-index-item.entity';
import {
    DefaultSearchPluginInitOptions,
    ProductChannelMessageData,
    ReindexMessageResponse,
    UpdateAssetMessageData,
    UpdateIndexQueueJobData,
    UpdateProductMessageData,
    UpdateVariantMessageData,
    UpdateVariantsByIdJobData,
    VariantChannelMessageData,
} from '../types';

import { dedupeSearchIndexItems } from './index-item-utils';
import { MutableRequestContext } from './mutable-request-context';
import { POSTGRES_MAX_INDEXED_TEXT_BYTES, truncateToUtf8Bytes } from './truncate-to-utf8-bytes';

export const BATCH_SIZE = 1000;
export const productRelations = [
    'translations',
    'featuredAsset',
    'facetValues',
    'facetValues.facet',
    'variants',
    'channels',
];
export const variantRelations = [
    'translations',
    'taxCategory',
    'featuredAsset',
    'facetValues',
    'facetValues.facet',
    'product',
    'product.translations',
    'product.channels',
    'product.facetValues',
    'product.facetValues.facet',
    'collections',
    'collections.translations',
];
export const workerLoggerCtx = 'DefaultSearchPlugin Worker';

@Injectable()
export class IndexerController {
    private queue = new AsyncQueue('search-index');

    constructor(
        private connection: TransactionalConnection,
        private entityHydrator: EntityHydrator,
        private productPriceApplicator: ProductPriceApplicator,
        private configService: ConfigService,
        private requestContextCache: RequestContextCacheService,
        private productVariantService: ProductVariantService,
        private channelAssignmentService: ChannelAssignmentService,
        private requestContextService: RequestContextService,
        private channelService: ChannelService,
        @Inject(PLUGIN_INIT_OPTIONS) private options: DefaultSearchPluginInitOptions,
    ) {}

    reindex(job: Job<UpdateIndexQueueJobData>): Observable<ReindexMessageResponse> {
        const { ctx: rawContext } = job.data;
        return asyncObservable(async observer => {
            const ctx = await this.deserializeContext(rawContext);
            const timeStart = Date.now();
            // TODO(v4-channels P7-2): the reindex job loads the Channel when its ctx has none; the indexer will reindex per Store, with prices per Market.
            const channel = ctx.channel ?? (await this.loadChannel(ctx, ctx.channelId));
            const { count } = await this.getSearchIndexQueryBuilder(ctx, { channels: [channel], take: 1 });
            // TODO(v4-channels P7-2): the reindex log is labelled with the channel code.
            Logger.verbose(`Reindexing ${count} variants for channel ${ctx.channel.code}`, workerLoggerCtx);
            const batches = Math.ceil(count / BATCH_SIZE);

            // TODO(v4-channels P7-1): SearchIndexItem rows are keyed by channelId; the normalised index keys them by Store. Likely ctx.storeId.
            await this.connection.getRepository(ctx, SearchIndexItem).delete({ channelId: ctx.channelId });
            Logger.verbose('Deleted existing index items', workerLoggerCtx);

            for (let i = 0; i < batches; i++) {
                if (job.state === JobState.CANCELLED) {
                    throw new Error('reindex job was cancelled');
                }
                Logger.verbose(`Processing batch ${i + 1} of ${batches}`, workerLoggerCtx);
                const { variants } = await this.getSearchIndexQueryBuilder(ctx, {
                    channels: [channel],
                    take: BATCH_SIZE,
                    skip: i * BATCH_SIZE,
                });
                await this.saveVariants(ctx, variants);
                observer.next({
                    total: count,
                    completed: Math.min((i + 1) * BATCH_SIZE, count),
                    duration: +new Date() - timeStart,
                });
            }
            Logger.verbose('Completed reindexing', workerLoggerCtx);

            return {
                total: count,
                completed: count,
                duration: +new Date() - timeStart,
            };
        });
    }

    updateVariantsById(job: Job<UpdateVariantsByIdJobData>): Observable<ReindexMessageResponse> {
        const { ctx: rawContext, ids } = job.data;
        return asyncObservable(async observer => {
            const ctx = await this.deserializeContext(rawContext);
            const timeStart = Date.now();
            if (ids.length) {
                const batches = Math.ceil(ids.length / BATCH_SIZE);
                Logger.verbose(`Updating ${ids.length} variants...`);

                for (let i = 0; i < batches; i++) {
                    if (job.state === JobState.CANCELLED) {
                        throw new Error('updateVariantsById job was cancelled');
                    }
                    const begin = i * BATCH_SIZE;
                    const end = begin + BATCH_SIZE;
                    Logger.verbose(`Updating ids from index ${begin} to ${end}`);
                    const batchIds = ids.slice(begin, end);
                    const { variants: batch } = await this.getSearchIndexQueryBuilder(ctx, {
                        channels: await this.getAllChannels(ctx),
                        productVariantIds: batchIds,
                        take: batchIds.length,
                    });

                    await this.saveVariants(ctx, batch);
                    observer.next({
                        total: ids.length,
                        completed: Math.min((i + 1) * BATCH_SIZE, ids.length),
                        duration: +new Date() - timeStart,
                    });
                }
            }
            Logger.verbose('Completed reindexing!');
            return {
                total: ids.length,
                completed: ids.length,
                duration: +new Date() - timeStart,
            };
        });
    }

    async updateProduct(data: UpdateProductMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        // TODO(v4-channels P7-2): reindexes the product for the job's channel; the indexer will update the Store's rows.
        return this.updateProductInChannel(ctx, data.productId, ctx.channelId);
    }

    async updateVariants(data: UpdateVariantMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        // TODO(v4-channels P7-2): reindexes the variants for the job's channel; the indexer will update the Store's rows.
        return this.updateVariantsInChannel(ctx, data.variantIds, ctx.channelId);
    }

    async deleteProduct(data: UpdateProductMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        return this.deleteProductInChannel(
            ctx,
            data.productId,
            (await this.getAllChannels(ctx)).map(x => x.id),
        );
    }

    async deleteVariant(data: UpdateVariantMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        const variants = await this.connection.getRepository(ctx, ProductVariant).find({
            where: { id: In(data.variantIds) },
        });
        if (variants.length) {
            await this.removeSearchIndexItems(
                ctx,
                variants.map(v => v.id),
                (await this.getAllChannels(ctx)).map(c => c.id),
            );
        }
        return true;
    }

    async assignProductToChannel(data: ProductChannelMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        return this.updateProductInChannel(ctx, data.productId, data.channelId);
    }

    async removeProductFromChannel(data: ProductChannelMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        return this.deleteProductInChannel(ctx, data.productId, [data.channelId]);
    }

    async assignVariantToChannel(data: VariantChannelMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        return this.updateVariantsInChannel(ctx, [data.productVariantId], data.channelId);
    }

    async removeVariantFromChannel(data: VariantChannelMessageData): Promise<boolean> {
        const ctx = await this.deserializeContext(data.ctx);
        const variant = await this.connection
            .getRepository(ctx, ProductVariant)
            .findOne({ where: { id: data.productVariantId } });
        await this.removeSearchIndexItems(ctx, [data.productVariantId], [data.channelId]);
        return true;
    }

    async updateAsset(data: UpdateAssetMessageData): Promise<boolean> {
        const id = data.asset.id;
        const ctx = await this.deserializeContext(data.ctx);

        function getFocalPoint(point?: { x: number; y: number }) {
            return point && point.x && point.y ? point : null;
        }

        const focalPoint = getFocalPoint(data.asset.focalPoint);
        await this.connection
            .getRepository(ctx, SearchIndexItem)
            .update({ productAssetId: id }, { productPreviewFocalPoint: focalPoint });
        await this.connection
            .getRepository(ctx, SearchIndexItem)
            .update({ productVariantAssetId: id }, { productVariantPreviewFocalPoint: focalPoint });
        return true;
    }

    async deleteAsset(data: UpdateAssetMessageData): Promise<boolean> {
        const id = data.asset.id;
        const ctx = await this.deserializeContext(data.ctx);

        await this.connection
            .getRepository(ctx, SearchIndexItem)
            .update({ productAssetId: id }, { productAssetId: null });
        await this.connection
            .getRepository(ctx, SearchIndexItem)
            .update({ productVariantAssetId: id }, { productVariantAssetId: null });
        return true;
    }

    /**
     * The Asset if the Store's shop sees it. The default Channel's rows use the default Store's
     * view, though the Admin API in the default Channel reads every owner.
     */
    private visibleInStore(asset: Asset | null | undefined, storeId: ID | undefined): Asset | undefined {
        // TODO(v4-channels P7-1): default-Channel rows hide other Stores' Assets from a global admin; the per-Store index takes the Store from the row.
        return asset && isVisibleInStore(asset, storeId) ? asset : undefined;
    }

    /**
     * Resolves the catalog prices of the variants in one query per Channel and currency of their
     * index rows, rather than one per variant and row. Each variant object then carries its prices.
     */
    private async preloadPrices(
        ctx: MutableRequestContext,
        variants: ProductVariant[],
        channelsOf: Map<string, Channel[]>,
        channelScopes: Map<string, RequestContextScope>,
    ) {
        const groups = new Map<string, { channel: Channel; market: Market; variants: ProductVariant[] }>();
        for (const variant of variants) {
            for (const channel of channelsOf.get(String(variant.id)) ?? []) {
                for (const market of await this.marketsToIndex(ctx, channel, channelScopes)) {
                    const key = `${String(channel.id)}:${String(market.id)}`;
                    const group = groups.get(key) ?? { channel, market, variants: [] };
                    group.variants.push(variant);
                    groups.set(key, group);
                }
            }
        }
        for (const group of groups.values()) {
            await this.setChannel(ctx, group.channel, channelScopes, group.market);
            await this.productPriceApplicator.preloadChannelPrices(ctx, group.variants);
        }
    }

    /**
     * The Markets of the Channel's Store which get index rows. With the `indexCurrencyCode` option
     * that is one per currency: the default Market for its currency, and the first Market (by id)
     * of each other currency. Otherwise only the default Market.
     */
    private async marketsToIndex(
        ctx: MutableRequestContext,
        channel: Channel,
        scopes: Map<string, RequestContextScope>,
    ): Promise<Market[]> {
        const { store, market } = await this.scopeOfChannel(ctx, channel, scopes);
        if (!market || !store || !this.options.indexCurrencyCode) {
            return market ? [market] : [];
        }
        const markets = [market];
        for (const other of await this.channelService.getStoreMarkets(ctx, store.id)) {
            if (!markets.some(m => m.currencyCode === other.currencyCode)) {
                markets.push(other);
            }
        }
        return markets;
    }

    /**
     * Switches the context to the Channel and to its Store, SalesChannel and its default Market,
     * or the given Market of its Store. The mirror lookup is cached per process, so this does not
     * query the database per call. A loop over many rows passes `scopes`, so that each Channel's
     * scope is looked up once.
     */
    private async setChannel(
        ctx: MutableRequestContext,
        channel: Channel,
        scopes?: Map<string, RequestContextScope>,
        market?: Market,
    ) {
        const scope = await this.scopeOfChannel(ctx, channel, scopes);
        ctx.setChannel(channel, { ...scope, market: market ?? scope.market });
    }

    private async scopeOfChannel(
        ctx: MutableRequestContext,
        channel: Channel,
        scopes?: Map<string, RequestContextScope>,
    ): Promise<RequestContextScope> {
        const key = String(channel.id);
        let scope = scopes?.get(key);
        if (!scope) {
            // Each row belongs to the Channel's Store, also when the job runs in a global context
            // without one
            const channelCtx = await this.requestContextService.forChannel(ctx, channel, { withStore: true });
            scope = {
                store: channelCtx.store,
                market: channelCtx.market,
                salesChannel: channelCtx.salesChannel,
            };
            scopes?.set(key, scope);
        }
        return scope;
    }

    /**
     * The worker's context, with the full Store, Market and SalesChannel rows. The job data holds
     * only their ids and scalar columns.
     */
    private deserializeContext(raw: SerializedRequestContext): Promise<MutableRequestContext> {
        return this.requestContextService.deserialize(raw, MutableRequestContext);
    }

    private async updateProductInChannel(
        ctx: MutableRequestContext,
        productId: ID,
        channelId: ID,
    ): Promise<boolean> {
        const channel = await this.loadChannel(ctx, channelId);
        await this.setChannel(ctx, channel);
        const product = await this.getProductInChannelQueryBuilder(ctx, productId, channel);

        if (product) {
            const affectedChannels = await this.getAllChannels(ctx, {
                where: {
                    availableLanguageCodes: In(product.translations.map(t => t.languageCode)),
                },
            });
            const { variants: updatedVariants } = await this.getSearchIndexQueryBuilder(ctx, {
                channels: unique(affectedChannels.concat(channel)),
                productId,
            });
            if (updatedVariants.length === 0) {
                const clone = new Product({ id: product.id });
                await this.entityHydrator.hydrate(ctx, clone, { relations: ['translations'] });
                product.translations = clone.translations;
                await this.saveSyntheticVariant(ctx, product);
            } else {
                // Only the variants which the Store of this Channel lists, with or without a Listing
                // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
                const storeIdsOf = await this.channelAssignmentService.getStoreIdsOfMembers(
                    ctx,
                    ProductVariant,
                    updatedVariants.map(v => v.id),
                    [ctx.channelId],
                );
                const variantsInCurrentChannel = updatedVariants.filter(
                    v => !!storeIdsOf.get(String(v.id))?.length,
                );

                Logger.verbose(`Updating ${variantsInCurrentChannel.length} variants`, workerLoggerCtx);
                if (variantsInCurrentChannel.length) {
                    await this.saveVariants(ctx, variantsInCurrentChannel);
                }
            }
        }
        return true;
    }

    private async updateVariantsInChannel(
        ctx: MutableRequestContext,
        variantIds: ID[],
        channelId: ID,
    ): Promise<boolean> {
        if (!variantIds.length) {
            return true;
        }
        const channel = await this.loadChannel(ctx, channelId);
        await this.setChannel(ctx, channel);
        const { variants } = await this.getSearchIndexQueryBuilder(ctx, {
            channels: [channel],
            productVariantIds: variantIds,
            take: variantIds.length,
        });

        if (variants) {
            Logger.verbose(`Updating ${variants.length} variants`, workerLoggerCtx);
            await this.saveVariants(ctx, variants);
        }
        return true;
    }

    private async deleteProductInChannel(
        ctx: RequestContext,
        productId: ID,
        channelIds: ID[],
    ): Promise<boolean> {
        const channels = await Promise.all(channelIds.map(channelId => this.loadChannel(ctx, channelId)));
        const product = await this.getProductInChannelQueryBuilder(ctx, productId, ...channels);

        if (product) {
            const removedVariantIds = product.variants.map(v => v.id);
            if (removedVariantIds.length) {
                await this.removeSearchIndexItems(ctx, removedVariantIds, channelIds);
            }
        }
        return true;
    }

    private async loadChannel(ctx: RequestContext, channelId: ID): Promise<Channel> {
        return await this.connection.getRepository(ctx, Channel).findOneOrFail({ where: { id: channelId } });
    }

    private async getAllChannels(
        ctx: RequestContext,
        options?: FindManyOptions<Channel>,
    ): Promise<Channel[]> {
        const repository = this.connection.getRepository(ctx, Channel);
        const channels = await repository.find({ ...options, relationLoadStrategy: 'query' });
        // A pure Seller's Channel has no Store to index
        return withoutPureSellerChannels(repository.manager, channels);
    }

    private async getSearchIndexQueryBuilder(
        ctx: RequestContext,
        options?: {
            productId?: ID;
            productVariantIds?: ID[];
            channels?: Channel[];
            take?: number;
            skip?: number;
        },
    ): Promise<{ variants: ProductVariant[]; count: number }> {
        const {
            productId = undefined,
            productVariantIds = undefined,
            channels = [],
            take,
            skip = 0,
        } = options ?? {};
        const where: FindOptionsWhere<ProductVariant> = {
            deletedAt: IsNull(),
            product: {
                deletedAt: IsNull(),
            },
        };
        if (productId) {
            where.productId = productId;
        }
        if (productVariantIds && productVariantIds.length > 0) {
            where.id = In(productVariantIds);
        }
        const qb = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('productvariant')
            .setFindOptions({
                loadEagerRelations: false,
                relations: findOptionsArrayToObject<ProductVariant>(variantRelations),
                where,
                take,
                skip,
                // Ordering makes the take/skip pagination deterministic, otherwise variants
                // can be repeated or skipped across batches when the catalog is concurrently
                // modified during a reindex.
                order: { id: 'ASC' },
                relationLoadStrategy: 'query',
            });
        // The variants which the Store of any of the Channels lists, with or without a Listing
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        const members = channels.map(channel =>
            this.channelAssignmentService.storeCatalogConditionOrThrow(
                qb,
                ProductVariant,
                'productvariant',
                channel.id,
                'member',
            ),
        );
        qb.andWhere(members.length ? `(${members.join(' OR ')})` : '1 = 0');
        const [variants, count] = await qb.getManyAndCount();
        return { variants, count };
    }

    /**
     * The Products and Collections of the variants which each of their Stores lists, keyed by the
     * id of the Store's Channel.
     */
    private async getListedInStores(
        ctx: RequestContext,
        variants: ProductVariant[],
        channelsOf: Map<string, Channel[]>,
    ) {
        const productIds = unique(variants.map(v => v.productId));
        const variantIds = variants.map(v => v.id);
        const collectionIds = unique(variants.flatMap(v => v.collections.map(c => c.id)));
        const channelIds = unique([...channelsOf.values()].flat().map(c => String(c.id)));
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        const listed = await Promise.all(
            channelIds.map(channelId =>
                Promise.all(
                    (
                        [
                            [Product, productIds],
                            [ProductVariant, variantIds],
                            [Collection, collectionIds],
                        ] as const
                    ).map(([type, ids]) =>
                        this.channelAssignmentService.getIdsListedInStore(ctx, type, ids, channelId),
                    ),
                ),
            ),
        );
        const listedProducts = new Map(channelIds.map((id, i) => [id, listed[i][0]]));
        const listedVariants = new Map(channelIds.map((id, i) => [id, listed[i][1]]));
        const listedCollections = new Map(channelIds.map((id, i) => [id, listed[i][2]]));
        return { listedProducts, listedVariants, listedCollections };
    }

    private async getProductInChannelQueryBuilder(
        ctx: RequestContext,
        productId: ID,
        ...channels: Channel[]
    ): Promise<Product | undefined> {
        const channelLanguages = unique(
            channels.flatMap(c => c.availableLanguageCodes).concat(this.configService.defaultLanguageCode),
        );

        // A Product can be in a Store without a row there: see storeCatalogCondition.
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        const memberQb = this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder('product')
            .select('product.id')
            .where('product.id = :productId', { productId });
        const conditions = channels.map(channel =>
            this.channelAssignmentService.storeCatalogCondition(
                memberQb,
                Product,
                'product',
                channel.id,
                'member',
            ),
        );
        if (!conditions.length || !(await memberQb.andWhere(`(${conditions.join(' OR ')})`).getOne())) {
            return undefined;
        }
        const product = await this.connection.getRepository(ctx, Product).findOne({
            loadEagerRelations: false,
            relations: findOptionsArrayToObject<Product>(productRelations),
            relationLoadStrategy: 'query',
            where: { id: Equal(productId) },
        });
        return product ?? undefined;
    }

    private async saveVariants(ctx: MutableRequestContext, variants: ProductVariant[]) {
        const items: SearchIndexItem[] = [];

        await this.removeSyntheticVariants(ctx, variants);
        const productMap = new Map<ID, Product>();
        // A variant is indexed in the Channels of the Stores of which it is a member, with or without
        // a Listing. It is indexed as enabled there only if it is enabled globally and listed in the
        // Store (see isEnabledInChannel), and its Product is enabled and listed in the Store.
        const channelsOf = await this.channelAssignmentService.getChannelsOfMembers(
            ctx,
            ProductVariant,
            variants.map(v => v.id),
            { defaultTaxZone: true },
        );
        const { listedProducts, listedVariants, listedCollections } = await this.getListedInStores(
            ctx,
            variants,
            channelsOf,
        );

        // TODO(v4-channels P7-2): the indexer loop re-scopes the ctx to each channel of a variant; it will iterate the Stores and their Markets.
        const originalChannel = ctx.channel;
        const originalScope = { store: ctx.store, market: ctx.market, salesChannel: ctx.salesChannel };
        // The scope of each Channel, looked up once rather than per variant, language and currency
        const channelScopes = new Map<string, RequestContextScope>();
        await this.preloadPrices(ctx, variants, channelsOf, channelScopes);
        for (const variant of variants) {
            ctx.setChannel(originalChannel, originalScope);
            const variantChannels = channelsOf.get(String(variant.id)) ?? [];
            if (!variantChannels.length) {
                continue;
            }
            let product = productMap.get(variant.productId);
            if (!product) {
                // The Product is loaded in the Stores which the rows are written for, not in the
                // Store of the context: a job's ids can name variants which that Store doesn't have.
                product = await this.getProductInChannelQueryBuilder(
                    ctx,
                    variant.productId,
                    ...variantChannels,
                );
                if (!product) {
                    throw new Error('Product not found for variant!');
                }
                productMap.set(variant.productId, product);
            }
            const channelIds = variantChannels.map(x => x.id);
            for (const channel of variantChannels) {
                // Each Channel's rows are written in its own languages, whichever Store the context has
                // TODO(v4-channels P7-1): the indexed languages come from each Channel; they will come from the Markets of its Store.
                for (const languageCode of unique(channel.availableLanguageCodes)) {
                    const productTranslation = this.getTranslation(product, languageCode);
                    const variantTranslation = this.getTranslation(variant, languageCode);
                    for (const market of await this.marketsToIndex(ctx, channel, channelScopes)) {
                        const currencyCode = market.currencyCode;
                        await this.setChannel(ctx, channel, channelScopes, market);
                        // Collection slugs are unique per channel, so only record the
                        // collections that belong to the channel of this index row.
                        const channelCollections = variant.collections.filter(c =>
                            listedCollections.get(String(channel.id))?.has(String(c.id)),
                        );
                        const collectionTranslations = channelCollections.map(c =>
                            this.getTranslation(c, languageCode),
                        );

                        // TODO(v4-channels P7-2): also index the default offer's price (the buy box); the index has the shop's own price.
                        await this.productPriceApplicator.applyChannelPriceAndTax(variant, ctx);
                        // The row is read by this Store's shop, which does not see an Asset owned
                        // by another Store
                        const productAsset = this.visibleInStore(product.featuredAsset, ctx.store?.id);
                        const variantAsset = this.visibleInStore(variant.featuredAsset, ctx.store?.id);
                        const item = new SearchIndexItem({
                            // TODO(v4-channels P7-1): SearchIndexItem rows are keyed by channelId; the normalised index keys them by Store. Likely ctx.storeId.
                            channelId: ctx.channelId,
                            languageCode,
                            currencyCode,
                            productVariantId: variant.id,
                            // A row with no price in its currency is disabled (see enabled), so 0 is never shown
                            price: variant.price ?? 0,
                            priceWithTax: variant.priceWithTax ?? 0,
                            sku: variant.sku,
                            enabled:
                                product.enabled &&
                                !!listedProducts.get(String(channel.id))?.has(String(product.id)) &&
                                isEnabledInChannel(
                                    variant.enabled,
                                    !!listedVariants.get(String(channel.id))?.has(String(variant.id)),
                                ) &&
                                // A price in another currency of the Channel does not price this row
                                variant.listPrice != null,
                            slug: productTranslation?.slug ?? '',
                            productId: product.id,
                            productName: this.constrainIndexedText(productTranslation?.name ?? ''),
                            description: this.constrainIndexedText(productTranslation?.description ?? ''),
                            productVariantName: this.constrainIndexedText(variantTranslation?.name ?? ''),
                            productAssetId: productAsset ? productAsset.id : null,
                            productPreviewFocalPoint: productAsset ? productAsset.focalPoint : null,
                            productVariantPreviewFocalPoint: variantAsset ? variantAsset.focalPoint : null,
                            productVariantAssetId: variantAsset ? variantAsset.id : null,
                            productPreview: productAsset ? productAsset.preview : '',
                            productVariantPreview: variantAsset ? variantAsset.preview : '',
                            channelIds: channelIds.map(x => x.toString()),
                            facetIds: this.getFacetIds(variant, product),
                            facetValueIds: this.getFacetValueIds(variant, product),
                            collectionIds: channelCollections.map(c => c.id.toString()),
                            collectionSlugs:
                                collectionTranslations.map(c => c?.slug).filter(notNullOrUndefined) ?? [],
                        });
                        if (this.options.indexStockStatus) {
                            item.inStock =
                                0 < (await this.productVariantService.getSaleableStockLevel(ctx, variant));
                            const productInStock = await this.requestContextCache.get(
                                ctx,
                                // TODO(v4-channels P7-1): the index has one row per Channel, so it holds the stock of the context's Market and SalesChannel only.
                                `productVariantsStock-${variant.productId}-${ctx.channelId}-${String(ctx.market?.id)}-${String(ctx.salesChannel?.id)}`,
                                () =>
                                    this.connection
                                        .getRepository(ctx, ProductVariant)
                                        .find({
                                            loadEagerRelations: false,
                                            where: {
                                                productId: variant.productId,
                                                deletedAt: IsNull(),
                                            },
                                        })
                                        .then(_variants =>
                                            Promise.all(
                                                _variants.map(v =>
                                                    this.productVariantService.getSaleableStockLevel(ctx, v),
                                                ),
                                            ),
                                        )
                                        .then(stockLevels => stockLevels.some(stockLevel => 0 < stockLevel)),
                            );
                            item.productInStock = productInStock;
                        }
                        items.push(item);
                    }
                }
            }
        }
        ctx.setChannel(originalChannel, originalScope);

        await this.queue.push(() => this.upsertSearchIndexItems(ctx, items));
    }

    /**
     * If a Product has no variants, we create a synthetic variant for the purposes
     * of making that product visible via the search query.
     */
    private async saveSyntheticVariant(ctx: RequestContext, product: Product) {
        const productTranslation = this.getTranslation(product, ctx.languageCode);
        const productAsset = this.visibleInStore(product.featuredAsset, ctx.store?.id);
        const item = new SearchIndexItem({
            // TODO(v4-channels P7-1): SearchIndexItem rows are keyed by channelId; the normalised index keys them by Store. Likely ctx.storeId.
            channelId: ctx.channelId,
            currencyCode: ctx.currencyCode,
            languageCode: ctx.languageCode,
            productVariantId: 0,
            price: 0,
            priceWithTax: 0,
            sku: '',
            enabled: false,
            slug: productTranslation.slug,
            productId: product.id,
            productName: this.constrainIndexedText(productTranslation.name),
            description: this.constrainIndexedText(productTranslation.description),
            productVariantName: this.constrainIndexedText(productTranslation.name),
            productAssetId: productAsset?.id ?? null,
            productPreviewFocalPoint: productAsset?.focalPoint ?? null,
            productVariantPreviewFocalPoint: null,
            productVariantAssetId: null,
            productPreview: productAsset?.preview ?? '',
            productVariantPreview: '',
            // TODO(v4-channels P7-1): channelIds lists the channels the item is available in; the normalised index replaces it with the item's Store assignments.
            channelIds: [ctx.channelId.toString()],
            facetIds: product.facetValues?.map(fv => fv.facet.id.toString()) ?? [],
            facetValueIds: product.facetValues?.map(fv => fv.id.toString()) ?? [],
            collectionIds: [],
            collectionSlugs: [],
        });
        await this.queue.push(() => this.upsertSearchIndexItems(ctx, [item]));
    }

    /**
     * Persists the given items with an atomic upsert on the composite primary key, so that
     * concurrent index writes (e.g. a reindex racing an update job in another worker process,
     * or synthetic variant-less product rows, which all share `productVariantId: 0`) converge
     * on the latest state rather than throwing a duplicate-key error, as the non-atomic
     * check-then-insert of `save()` does.
     * See https://github.com/vendurehq/vendure/issues/4805
     */
    private async upsertSearchIndexItems(ctx: RequestContext, items: SearchIndexItem[]) {
        // The primary key is derived from the entity metadata because it is dynamic:
        // the `indexCurrencyCode` option adds `currencyCode` as a fourth primary column.
        const primaryKeyProperties = this.connection.rawConnection
            .getMetadata(SearchIndexItem)
            .primaryColumns.map(column => column.propertyName);
        const dedupedItems = dedupeSearchIndexItems(items, primaryKeyProperties);
        const repository = this.connection.getRepository(ctx, SearchIndexItem);
        // A SearchIndexItem row binds ~24 parameters, so 500 rows per statement stays
        // safely within the bound-parameter limits of all supported drivers (the lowest
        // being sqlite's 32766).
        const chunkSize = 500;
        for (let i = 0; i < dedupedItems.length; i += chunkSize) {
            await repository.upsert(dedupedItems.slice(i, i + chunkSize), primaryKeyProperties);
        }
    }

    /**
     * Removes any synthetic variants for the given product
     */
    private async removeSyntheticVariants(ctx: RequestContext, variants: ProductVariant[]) {
        const prodIds = unique(variants.map(v => v.productId));
        for (const productId of prodIds) {
            await this.queue.push(() =>
                this.connection.getRepository(ctx, SearchIndexItem).delete({
                    productId,
                    sku: '',
                    price: 0,
                }),
            );
        }
    }

    private getTranslation<T extends Translatable>(
        translatable: T,
        languageCode: LanguageCode,
    ): Translation<T> {
        return (translatable.translations.find(t => t.languageCode === languageCode) ||
            translatable.translations.find(t => t.languageCode === this.configService.defaultLanguageCode) ||
            translatable.translations[0]) as unknown as Translation<T>;
    }

    private getFacetIds(variant: ProductVariant, product: Product): string[] {
        const facetIds = (fv: FacetValue) => fv.facet.id.toString();
        const variantFacetIds = variant.facetValues.map(facetIds);
        const productFacetIds = product.facetValues.map(facetIds);
        return unique([...variantFacetIds, ...productFacetIds]);
    }

    private getFacetValueIds(variant: ProductVariant, product: Product): string[] {
        const facetValueIds = (fv: FacetValue) => fv.id.toString();
        const variantFacetValueIds = variant.facetValues.map(facetValueIds);
        const productFacetValueIds = product.facetValues.map(facetValueIds);
        return unique([...variantFacetValueIds, ...productFacetValueIds]);
    }

    /**
     * Remove items from the search index
     */
    private async removeSearchIndexItems(
        ctx: RequestContext,
        variantIds: ID[],
        channelIds: ID[],
        ...languageCodes: LanguageCode[]
    ) {
        const keys: Array<Partial<SearchIndexItem>> = [];
        for (const productVariantId of variantIds) {
            for (const channelId of channelIds) {
                if (languageCodes.length > 0) {
                    for (const languageCode of languageCodes) {
                        keys.push({
                            productVariantId,
                            channelId,
                            languageCode,
                        });
                    }
                } else {
                    keys.push({
                        productVariantId,
                        channelId,
                    });
                }
            }
        }
        await this.queue.push(() => this.connection.getRepository(ctx, SearchIndexItem).delete(keys as any));
    }

    /**
     * Prevent postgres errors from too-long indices
     * https://github.com/vendurehq/vendure/issues/745
     */
    private constrainIndexedText(text: string): string {
        const { type } = this.connection.rawConnection.options;
        const isPostgresLike = type === 'postgres' || type === 'aurora-postgres' || type === 'cockroachdb';
        if (isPostgresLike) {
            return truncateToUtf8Bytes(text, POSTGRES_MAX_INDEXED_TEXT_BYTES);
        }
        return text;
    }
}
