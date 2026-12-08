import { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SearchReindexResponse } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { Observable, Subject } from 'rxjs';
import { bufferTime, delay, filter } from 'rxjs/operators';
import { Column, Index, IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { EventBus } from '../../event-bus/event-bus';
import { AssetEvent } from '../../event-bus/events/asset-event';
import { CollectionModificationEvent } from '../../event-bus/events/collection-modification-event';
import { ListingEvent } from '../../event-bus/events/listing-event';
import { MarketEvent } from '../../event-bus/events/market-event';
import { MarketTaxSettingsEvent } from '../../event-bus/events/market-tax-settings-event';
import { PriceListEntryEvent } from '../../event-bus/events/price-list-entry-event';
import { PriceListEvent } from '../../event-bus/events/price-list-event';
import { PriceListValidityEvent } from '../../event-bus/events/price-list-validity-event';
import { ProductEvent } from '../../event-bus/events/product-event';
import { ProductStoreEvent } from '../../event-bus/events/product-store-event';
import { ProductVariantEvent } from '../../event-bus/events/product-variant-event';
import { StockMovementEvent } from '../../event-bus/events/stock-movement-event';
import { StoreGlobalCatalogEvent } from '../../event-bus/events/store-global-catalog-event';
import { StoreStockSettingsEvent } from '../../event-bus/events/store-stock-settings-event';
import { TaxRateEvent } from '../../event-bus/events/tax-rate-event';
import { VendureEvent } from '../../event-bus/vendure-event';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { ProcessContext } from '../../process-context/process-context';
import { StockLevelService } from '../../service/services/stock-level.service';
import { PluginCommonModule } from '../plugin-common.module';
import { VendurePlugin } from '../vendure-plugin';

import { stockStatusExtension } from './api/api-extensions';
import { AdminFulltextSearchResolver, ShopFulltextSearchResolver } from './api/fulltext-search.resolver';
import { BUFFER_SEARCH_INDEX_UPDATES, PLUGIN_INIT_OPTIONS } from './constants';
import { searchIndexEntities } from './entities/search-index-entities';
import { SearchItem } from './entities/search-item.entity';
import { SearchPrice } from './entities/search-price.entity';
import { FulltextSearchService } from './fulltext-search.service';
import { IndexerController } from './indexer/indexer.controller';
import {
    emptySearchIndexScope,
    isEmptySearchIndexScope,
    mergeSearchIndexScopes,
    SearchIndexScope,
    SearchIndexScopeMapper,
} from './indexer/search-index-scope';
import { DbSearchIndexScopeData } from './indexer/search-index-scope-data';
import { SearchIndexService } from './indexer/search-index.service';
import { SearchJobBufferService } from './search-job-buffer/search-job-buffer.service';
import { DefaultSearchPluginInitOptions } from './types';

export interface DefaultSearchReindexResponse extends SearchReindexResponse {
    timeTaken: number;
    indexedItemCount: number;
}

/** How long the changes are collected for one search index job */
const SCOPE_BUFFER_MS = 50;

/**
 * @description
 * The DefaultSearchPlugin provides a full-text Product search based on the full-text searching capabilities of the
 * underlying database.
 *
 * The DefaultSearchPlugin is bundled with the `\@vendure/core` package. If you are not using an alternative search
 * plugin, then make sure this one is used, otherwise you will not be able to search products via the
 * [`search` query](/reference/graphql-api/shop/queries#search).
 *
 * :::caution
 * Note that the quality of the fulltext search capabilities varies depending on the underlying database being used. For example,
 * the MySQL & Postgres implementations will typically yield better results than the SQLite implementation.
 * :::
 *
 * It passes the search plugin contract of `\@vendure/testing` on Postgres, MySQL, MariaDB and SQLite.
 * Its engine check is the contract's `price-range-filter` case, which runs a price range filter
 * after grouped searches with facets. The SQL databases count and filter in one statement, with
 * no cache between searches, so the case holds whatever ran before it.
 *
 * @example
 * ```ts
 * import { DefaultSearchPlugin, VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   // Add an instance of the plugin to the plugins array
 *   plugins: [
 *     DefaultSearchPlugin.init({
 *       bufferUpdates: true,
 *     }),
 *   ],
 * };
 * ```
 *
 * @docsCategory DefaultSearchPlugin
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    configuration: config => {
        DefaultSearchPlugin.addIndexColumnsToEntity(config.dbConnectionOptions.type);
        return config;
    },
    providers: [
        FulltextSearchService,
        SearchIndexService,
        IndexerController,
        SearchJobBufferService,
        { provide: PLUGIN_INIT_OPTIONS, useFactory: () => DefaultSearchPlugin.options },
        {
            provide: BUFFER_SEARCH_INDEX_UPDATES,
            useFactory: () => DefaultSearchPlugin.options.bufferUpdates === true,
        },
    ],
    adminApiExtensions: {
        schema: () =>
            DefaultSearchPlugin.options.indexStockStatus === true ? stockStatusExtension : undefined,
        resolvers: [AdminFulltextSearchResolver],
    },
    shopApiExtensions: {
        schema: () =>
            DefaultSearchPlugin.options.indexStockStatus === true ? stockStatusExtension : undefined,
        resolvers: [ShopFulltextSearchResolver],
    },
    entities: searchIndexEntities,
    compatibility: '>0.0.0',
})
export class DefaultSearchPlugin implements OnApplicationBootstrap, OnApplicationShutdown {
    static options: DefaultSearchPluginInitOptions = DefaultSearchPlugin.withDefaults({});
    private static indexColumnsAdded = false;

    private scopeMapper(ctx: RequestContext) {
        return new SearchIndexScopeMapper(new DbSearchIndexScopeData(this.connection, ctx));
    }

    /**
     * The scopes of the changes, which are merged over a short window into one job, so that the
     * events of one change, such as a variant with its price entries, or a burst of stock
     * movements, are indexed once. The window is that of the events' arrival, not of their
     * mapping, which reads the database: events published together stay in one job however long
     * each takes to map. A scope which could not be mapped is `undefined`.
     */
    private readonly scopes$ = new Subject<{
        ctx: RequestContext;
        scope: Promise<SearchIndexScope | undefined>;
    }>();

    /** The windows whose job is still being added, which shutdown waits for. */
    private readonly pendingWrites = new Set<Promise<void>>();

    /**
     * Maps each event to the rows of the index it touches, for a job which writes them.
     * `delayed` lets the transaction which published the event finish before the mapper reads.
     */
    private indexScopeOf<E extends { ctx: RequestContext }>(
        events$: Observable<E>,
        toScope: (mapper: SearchIndexScopeMapper, event: E) => SearchIndexScope | Promise<SearchIndexScope>,
        change: string,
        delayed = false,
    ) {
        (delayed ? events$.pipe(delay(1)) : events$).subscribe(event => {
            const scope = Promise.resolve()
                .then(() => toScope(this.scopeMapper(event.ctx), event))
                .catch(e => {
                    Logger.error(
                        `Could not update the search index after ${change}: ${e instanceof Error ? e.message : String(e)}`,
                        'DefaultSearchPlugin',
                        e instanceof Error ? e.stack : undefined,
                    );
                    return undefined;
                });
            this.scopes$.next({ ctx: event.ctx, scope });
        });
    }

    /**
     * Adds one job for the scopes of each window. The worker reads the rows by id, so the job
     * needs only one of the changes' contexts.
     */
    private writeScopes() {
        this.scopes$
            .pipe(
                bufferTime(SCOPE_BUFFER_MS),
                filter(items => 0 < items.length),
            )
            .subscribe(items => {
                const write = Promise.all(items.map(item => item.scope))
                    .then(scopes => {
                        const mapped = items
                            .map((item, i) => ({ ctx: item.ctx, scope: scopes[i] }))
                            .filter(
                                (item): item is { ctx: RequestContext; scope: SearchIndexScope } =>
                                    item.scope != null && !isEmptySearchIndexScope(item.scope),
                            );
                        if (!mapped.length) {
                            return;
                        }
                        const scope = mergeSearchIndexScopes(...mapped.map(item => item.scope));
                        return this.searchIndexService.updateScope(mapped[0].ctx, scope);
                    })
                    .catch(e =>
                        Logger.error(
                            `Could not add a search index job: ${e instanceof Error ? e.message : String(e)}`,
                            'DefaultSearchPlugin',
                            e instanceof Error ? e.stack : undefined,
                        ),
                    )
                    .then(() => undefined);
                this.pendingWrites.add(write);
                void write.finally(() => this.pendingWrites.delete(write));
            });
    }

    /** @internal */
    constructor(
        private eventBus: EventBus,
        private connection: TransactionalConnection,
        private searchIndexService: SearchIndexService,
        private jobQueueService: JobQueueService,
        private moduleRef: ModuleRef,
        private processContext: ProcessContext,
        private stockLevelService: StockLevelService,
    ) {}

    /**
     * The stock of a kit is the stock of its components, so a change of a component also writes
     * the price rows of the kits which use it. See `VariantComponentStrategy.getVariantsUsingComponents()`.
     */
    private async withKitsUsing(
        ctx: RequestContext,
        scope: SearchIndexScope | Promise<SearchIndexScope>,
        componentVariantIds: ID[],
    ): Promise<SearchIndexScope> {
        const kitIds = componentVariantIds.length
            ? await this.stockLevelService.getVariantsUsingComponents(ctx, componentVariantIds)
            : [];
        if (!kitIds.length) {
            return scope;
        }
        return mergeSearchIndexScopes(await scope, {
            ...emptySearchIndexScope(),
            memberPrices: { productIds: [], variantIds: kitIds },
        });
    }

    static init(options: DefaultSearchPluginInitOptions): Type<DefaultSearchPlugin> {
        this.options = this.withDefaults(options);
        return DefaultSearchPlugin;
    }

    private static withDefaults(options: DefaultSearchPluginInitOptions): DefaultSearchPluginInitOptions {
        return {
            ...options,
            indexStockStatus: options.indexStockStatus ?? true,
        };
    }

    /** @internal */
    async onApplicationBootstrap() {
        this.writeScopes();
        const on = <E extends VendureEvent & { ctx: RequestContext }>(
            type: Type<E>,
            toScope: (
                mapper: SearchIndexScopeMapper,
                event: E,
            ) => SearchIndexScope | Promise<SearchIndexScope>,
            change: string,
            delayed = false,
        ) => this.indexScopeOf(this.eventBus.ofType(type), toScope, change, delayed);

        on(ProductEvent, (m, e) => m.forProductEvent(e), 'a Product change');
        on(
            ProductVariantEvent,
            (m, e) =>
                this.withKitsUsing(
                    e.ctx,
                    m.forVariantEvent(e),
                    e.type === 'deleted' ? [] : e.entity.map(v => v.id),
                ),
            'a ProductVariant change',
        );
        on(ProductStoreEvent, (m, e) => m.forProductStoreEvent(e), 'a Product listing change');
        // A PAUSED variant stays in the index of the Store, as a disabled item
        on(ListingEvent, (m, e) => m.forListingEvent(e), 'a Listing change');
        on(
            StockMovementEvent,
            (m, e) =>
                this.withKitsUsing(
                    e.ctx,
                    m.forStockMovementEvent(e),
                    e.stockMovements.flatMap(movement =>
                        movement.productVariant ? [movement.productVariant.id] : [],
                    ),
                ),
            'a stock movement',
        );
        on(PriceListEvent, (m, e) => m.forPriceListEvent(e), 'a PriceList change');
        on(PriceListEntryEvent, (m, e) => m.forPriceListEntryEvent(e), 'a PriceList entry change');
        on(PriceListValidityEvent, (m, e) => m.forPriceListValidityEvent(e), 'a PriceList validity change');
        on(MarketEvent, (m, e) => m.forMarketEvent(e), 'a Market change');
        this.eventBus.ofType(AssetEvent).subscribe(event => {
            if (event.type === 'updated') {
                return this.searchIndexService.updateAsset(event.ctx, event.entity);
            }
            if (event.type === 'deleted') {
                return this.searchIndexService.deleteAsset(event.ctx, event.entity);
            }
        });

        on(CollectionModificationEvent, (m, e) => m.forCollectionModificationEvent(e), 'a Collection change');

        // The delay prevents a "TransactionNotStartedError" (in SQLite/sqljs) by allowing any existing
        // transactions to complete before a new job is added to the queue (assuming the SQL-based
        // JobQueueStrategy).
        // TODO: should be able to remove owing to f0fd6625
        on(TaxRateEvent, (m, e) => m.forTaxRateEvent(e), 'a TaxRate change', true);
        // A Store's globalCatalog decides which global Products it lists without a row
        on(
            StoreGlobalCatalogEvent,
            (m, e) => m.forStoreGlobalCatalogEvent(e),
            'a global catalog change',
            true,
        );
        // A Store's trackInventory and outOfStockThreshold decide whether the variants which
        // inherit them are in stock.
        on(
            StoreStockSettingsEvent,
            (m, e) => m.forStoreStockSettingsEvent(e),
            'a stock settings change',
            true,
        );
        // A Market's tax settings choose the rate of prices with no shipping address, and the rate
        // that tax-inclusive prices include.
        on(
            MarketTaxSettingsEvent,
            (m, e) => m.forMarketTaxSettingsEvent(e),
            'a Market tax settings change',
            true,
        );

        await this.initSearchStrategy();
        await this.warnIfIndexIsEmpty();
    }

    /**
     * Logs a warning when the catalogue has variants but the index has no price rows, as after an
     * upgrade, which drops the old index rather than migrating it. The index is not rebuilt here, as
     * a large catalogue should be rebuilt when the operator chooses. Only the server logs it, so
     * that each worker doesn't repeat it.
     */
    private async warnIfIndexIsEmpty() {
        if (!this.processContext.isServer) {
            return;
        }
        try {
            const repository = <T extends object>(entity: Type<T>) =>
                this.connection.rawConnection.getRepository(entity);
            if (await repository(SearchPrice).exists()) {
                return;
            }
            if (await repository(ProductVariant).exists({ where: { deletedAt: IsNull() } })) {
                Logger.warn(
                    'The search index is empty, though the catalogue has variants, so search returns ' +
                        'no results. Run the `reindex` mutation to build it.',
                    'DefaultSearchPlugin',
                );
            }
        } catch (e) {
            Logger.error(
                `Could not check whether the search index is empty: ${e instanceof Error ? e.message : String(e)}`,
                'DefaultSearchPlugin',
            );
        }
    }

    /** @internal */
    async onApplicationShutdown(signal?: string) {
        // Adds the job of the last window, and stops the window's timer
        this.scopes$.complete();
        // The windows' mappers may still read the database, so their jobs are added before the
        // search strategy and the connection go
        await Promise.allSettled([...this.pendingWrites]);
        await this.destroySearchStrategy();
    }

    private async initSearchStrategy(): Promise<void> {
        const injector = new Injector(this.moduleRef);
        const searchService = injector.get(FulltextSearchService);
        if (typeof searchService.searchStrategy.init === 'function') {
            await searchService.searchStrategy.init(injector);
        }
    }

    private async destroySearchStrategy(): Promise<void> {
        const injector = new Injector(this.moduleRef);
        const searchService = injector.get(FulltextSearchService);
        if (typeof searchService.searchStrategy.destroy === 'function') {
            await searchService.searchStrategy.destroy();
        }
    }

    /**
     * Adds the index on the Market and the price of SearchPrice, which the price sort reads: its
     * price column is added by the money strategy, so it can't be declared on the class. On Postgres,
     * also adds the `tsv` column, which the indexer writes and the PostgresSearchStrategy searches, to
     * the SearchItem entity. Run from the `configuration` hook, as the database type is known only
     * there.
     *
     * @internal
     */
    static addIndexColumnsToEntity(dbType?: string) {
        if (this.indexColumnsAdded) {
            return;
        }
        this.indexColumnsAdded = true;
        Index(['marketId', 'price'])(SearchPrice);
        if (dbType === 'postgres' || dbType === 'aurora-postgres' || dbType === 'cockroachdb') {
            Column({ type: 'tsvector', nullable: true, select: false })(new SearchItem(), 'tsv');
            // The PostgresSearchStrategy creates the GIN text index on init, as an expression index
            // with the btree_gin extension, or on the column alone without it. They are registered so
            // that synchronize and generated migrations leave them in place.
            Index('IDX_search_item_owner_tsv', { synchronize: false })(SearchItem);
            Index('IDX_search_item_tsv', { synchronize: false })(SearchItem);
        }
    }
}
