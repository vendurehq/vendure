import { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SearchReindexResponse } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { buffer, debounceTime, delay, filter, map } from 'rxjs/operators';
import { Column, In, PrimaryColumn } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common';
import { idsAreEqual } from '../../common/utils';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel } from '../../entity/channel/channel.entity';
import { Market } from '../../entity/market/market.entity';
import { Region } from '../../entity/region/region.entity';
import { EventBus } from '../../event-bus/event-bus';
import { AssetEvent } from '../../event-bus/events/asset-event';
import { CollectionModificationEvent } from '../../event-bus/events/collection-modification-event';
import { ListingEvent } from '../../event-bus/events/listing-event';
import { MarketTaxSettingsEvent } from '../../event-bus/events/market-tax-settings-event';
import { ProductEvent } from '../../event-bus/events/product-event';
import { ProductStoreEvent } from '../../event-bus/events/product-store-event';
import { ProductVariantEvent } from '../../event-bus/events/product-variant-event';
import { StockMovementEvent } from '../../event-bus/events/stock-movement-event';
import { StoreStockSettingsEvent } from '../../event-bus/events/store-stock-settings-event';
import { TaxRateEvent } from '../../event-bus/events/tax-rate-event';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { RequestContextService } from '../../service/helpers/request-context/request-context.service';
import { getStoreIdOfChannel } from '../../service/helpers/utils/owner-scope';
import { StockLevelService } from '../../service/services/stock-level.service';
import { PluginCommonModule } from '../plugin-common.module';
import { VendurePlugin } from '../vendure-plugin';

import { stockStatusExtension } from './api/api-extensions';
import { AdminFulltextSearchResolver, ShopFulltextSearchResolver } from './api/fulltext-search.resolver';
import { BUFFER_SEARCH_INDEX_UPDATES, PLUGIN_INIT_OPTIONS } from './constants';
import { SearchIndexItem } from './entities/search-index-item.entity';
import { FulltextSearchService } from './fulltext-search.service';
import { IndexerController } from './indexer/indexer.controller';
import { SearchIndexService } from './indexer/search-index.service';
import { SearchJobBufferService } from './search-job-buffer/search-job-buffer.service';
import { DefaultSearchPluginInitOptions } from './types';

export interface DefaultSearchReindexResponse extends SearchReindexResponse {
    timeTaken: number;
    indexedItemCount: number;
}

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
        DefaultSearchPlugin.addIndexColumnsToEntity();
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
    entities: [SearchIndexItem],
    compatibility: '>0.0.0',
})
export class DefaultSearchPlugin implements OnApplicationBootstrap, OnApplicationShutdown {
    static options: DefaultSearchPluginInitOptions = DefaultSearchPlugin.withDefaults({});
    private static indexColumnsAdded = false;

    /**
     * A global TaxRate edited in one Channel changes the indexed prices of every
     * Channel whose default tax Zone or tax country it targets, before or after the edit. The index
     * holds prices with no Order, which get the zone rate of the default tax Zone, or the country
     * rate of the tax country, and tax-inclusive prices are split at the same rates.
     */
    private async reindexChannelsAffectedBy(event: TaxRateEvent) {
        const { ctx, entity: taxRate, previousTarget } = event;
        const targets = [
            { zoneId: taxRate.zone?.id ?? taxRate.zoneId, regionId: taxRate.region?.id ?? taxRate.regionId },
            ...(previousTarget ? [previousTarget] : []),
        ];
        const zoneIds = targets.map(t => t.zoneId).filter((id): id is ID => id != null);
        const regionIds = targets.map(t => t.regionId).filter((id): id is ID => id != null);
        const countryCodes = regionIds.length
            ? (await this.connection.getRepository(ctx, Region).find({ where: { id: In(regionIds) } })).map(
                  r => r.code,
              )
            : [];
        // The Stores with a Market whose default tax Zone or tax country the rate targets. A
        // Store-owned rate applies in its Store only.
        const markets = await this.connection.getRepository(ctx, Market).find({
            where: taxRate.ownerStoreId != null ? { storeId: taxRate.ownerStoreId } : {},
            select: { id: true, storeId: true, defaultTaxZoneId: true, taxCountryCode: true },
        });
        const storeIds = markets
            .filter(
                market =>
                    zoneIds.some(id => idsAreEqual(market.defaultTaxZoneId, id)) ||
                    (market.taxCountryCode != null && countryCodes.includes(market.taxCountryCode)),
            )
            .map(market => market.storeId);
        const channels = await this.connection.getRepository(ctx, Channel).find();
        for (const channel of channels) {
            if (storeIds.some(storeId => idsAreEqual(getStoreIdOfChannel(channel.id), storeId))) {
                // One Channel which can't be reindexed doesn't stop the others
                await this.reindexChannel(ctx, channel, 'a TaxRate change');
            }
        }
    }

    /** Reindexes the Channel of the Market's Store. */
    private async reindexStoreOf(ctx: RequestContext, market: Market, reason: string): Promise<void> {
        // TODO(v4-channels P11-2): the Store has the Channel's id while Channel exists.
        const channel = await this.connection
            .getRepository(ctx, Channel)
            .findOne({ where: { id: market.storeId } });
        if (channel) {
            await this.reindexChannel(ctx, channel, `the Market "${market.code}" had ${reason}`);
        }
    }

    /** Reindexes the Channel in its own Store, Market and SalesChannel, and logs a failure. */
    private async reindexChannel(ctx: RequestContext, channel: Channel, reason: string): Promise<void> {
        try {
            await this.searchIndexService.reindex(await this.requestContextService.forChannel(ctx, channel));
        } catch (e) {
            Logger.error(
                `Could not reindex Channel "${channel.code}" after ${reason}: ${e instanceof Error ? e.message : String(e)}`,
                'DefaultSearchPlugin',
                e instanceof Error ? e.stack : undefined,
            );
        }
    }

    /** @internal */
    constructor(
        private eventBus: EventBus,
        private connection: TransactionalConnection,
        private searchIndexService: SearchIndexService,
        private jobQueueService: JobQueueService,
        private moduleRef: ModuleRef,
        private requestContextService: RequestContextService,
        private stockLevelService: StockLevelService,
    ) {}

    /**
     * The stock of a kit is the stock of its components, so a kit is indexed again when one of its
     * components changes. See `VariantComponentStrategy.getVariantsUsingComponents()`.
     */
    private async updateKitsUsing(ctx: RequestContext, componentVariantIds: ID[]) {
        const kitIds = await this.stockLevelService.getVariantsUsingComponents(ctx, componentVariantIds);
        if (kitIds.length) {
            await this.searchIndexService.updateVariantsById(ctx, kitIds);
        }
    }

    static init(options: DefaultSearchPluginInitOptions): Type<DefaultSearchPlugin> {
        this.options = this.withDefaults(options);
        return DefaultSearchPlugin;
    }

    private static withDefaults(options: DefaultSearchPluginInitOptions): DefaultSearchPluginInitOptions {
        return {
            ...options,
            indexStockStatus: options.indexStockStatus ?? true,
            indexCurrencyCode: options.indexCurrencyCode ?? true,
        };
    }

    /** @internal */
    async onApplicationBootstrap() {
        this.eventBus.ofType(ProductEvent).subscribe(event => {
            if (event.type === 'deleted') {
                return this.searchIndexService.deleteProduct(event.ctx, event.entity);
            } else {
                return this.searchIndexService.updateProduct(event.ctx, event.entity);
            }
        });
        this.eventBus.ofType(ProductVariantEvent).subscribe(async event => {
            if (event.type === 'deleted') {
                return this.searchIndexService.deleteVariant(event.ctx, event.entity);
            } else {
                await this.searchIndexService.updateVariants(event.ctx, event.entity);
                return this.updateKitsUsing(
                    event.ctx,
                    event.entity.map(v => v.id),
                );
            }
        });
        this.eventBus.ofType(AssetEvent).subscribe(event => {
            if (event.type === 'updated') {
                return this.searchIndexService.updateAsset(event.ctx, event.entity);
            }
            if (event.type === 'deleted') {
                return this.searchIndexService.deleteAsset(event.ctx, event.entity);
            }
        });
        this.eventBus.ofType(ProductStoreEvent).subscribe(event => {
            // TODO(v4-channels P11-2): the search index is keyed by Channel, and a Store has the id of its Channel while Channel exists.
            if (event.listed.after) {
                return this.searchIndexService.assignProductToChannel(
                    event.ctx,
                    event.product.id,
                    event.store.id,
                );
            } else {
                return this.searchIndexService.removeProductFromChannel(
                    event.ctx,
                    event.product.id,
                    event.store.id,
                );
            }
        });
        this.eventBus.ofType(ListingEvent).subscribe(event => {
            if (event.variantCreated) {
                // The ProductVariantEvent of type 'created' indexes the new variant in all its Stores
                return;
            }
            // A PAUSED variant stays in the index of the Store, as a disabled item
            // TODO(v4-channels P11-2): the search index is keyed by Channel, and a Store has the id of its Channel while Channel exists.
            if (event.status.after != null) {
                return this.searchIndexService.assignVariantToChannel(
                    event.ctx,
                    event.productVariant.id,
                    event.store.id,
                );
            } else {
                return this.searchIndexService.removeVariantFromChannel(
                    event.ctx,
                    event.productVariant.id,
                    event.store.id,
                );
            }
        });

        this.eventBus.ofType(StockMovementEvent).subscribe(async event => {
            await this.searchIndexService.updateVariants(
                event.ctx,
                event.stockMovements.map(m => m.productVariant),
            );
            return this.updateKitsUsing(
                event.ctx,
                event.stockMovements.map(m => m.productVariant.id),
            );
        });

        // TODO: Remove this buffering logic because because we have dedicated buffering based on #1137
        const collectionModification$ = this.eventBus.ofType(CollectionModificationEvent);
        const closingNotifier$ = collectionModification$.pipe(debounceTime(50));
        collectionModification$
            .pipe(
                buffer(closingNotifier$),
                filter(events => 0 < events.length),
                map(events => ({
                    ctx: events[0].ctx,
                    ids: events.reduce((ids, e) => [...ids, ...e.productVariantIds], [] as ID[]),
                })),
                filter(e => 0 < e.ids.length),
            )
            .subscribe(events => {
                return this.searchIndexService.updateVariantsById(events.ctx, events.ids);
            });

        this.eventBus
            .ofType(TaxRateEvent)
            // The delay prevents a "TransactionNotStartedError" (in SQLite/sqljs) by allowing any existing
            // transactions to complete before a new job is added to the queue (assuming the SQL-based
            // JobQueueStrategy).
            // TODO: should be able to remove owing to f0fd6625
            .pipe(delay(1))
            .subscribe(event =>
                this.reindexChannelsAffectedBy(event).catch(e =>
                    Logger.error(
                        `Could not reindex the Channels affected by a TaxRate change: ${e instanceof Error ? e.message : String(e)}`,
                        'DefaultSearchPlugin',
                        e instanceof Error ? e.stack : undefined,
                    ),
                ),
            );

        // A Store's trackInventory and outOfStockThreshold decide whether the variants which
        // inherit them are in stock.
        this.eventBus
            .ofType(StoreStockSettingsEvent)
            // See the TaxRateEvent subscription above.
            .pipe(delay(1))
            .subscribe(async event => {
                // TODO(v4-channels P7-1): the index is per Channel, and the Store's Channel has its id.
                const channel = await this.connection.getRepository(event.ctx, Channel).findOne({
                    where: { id: event.store.id },
                    relations: { defaultTaxZone: true, defaultShippingZone: true, seller: true },
                });
                if (channel) {
                    await this.reindexChannel(event.ctx, channel, 'a stock settings change');
                }
            });

        // A Market's tax settings choose the rate of prices with no shipping address, and the rate
        // that tax-inclusive prices include.
        this.eventBus
            .ofType(MarketTaxSettingsEvent)
            // See the TaxRateEvent subscription above.
            .pipe(delay(1))
            .subscribe(event => this.reindexStoreOf(event.ctx, event.market, 'a change of its tax settings'));

        await this.initSearchStrategy();
    }

    /** @internal */
    async onApplicationShutdown(signal?: string) {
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
     * Adds the columns needed by the `indexStockStatus` and `indexCurrencyCode` options to the
     * SearchIndexItem entity, unless they are turned off. Run from the `configuration` hook rather
     * than `init()`, so that a plugin used without calling `init()` gets the columns too.
     *
     * @internal
     */
    static addIndexColumnsToEntity() {
        if (this.indexColumnsAdded) {
            return;
        }
        this.indexColumnsAdded = true;
        const instance = new SearchIndexItem();
        if (this.options.indexStockStatus === true) {
            Column({ type: 'boolean', default: true })(instance, 'inStock');
            Column({ type: 'boolean', default: true })(instance, 'productInStock');
        }
        if (this.options.indexCurrencyCode === true) {
            // ISO 4217 codes are 3 characters. The explicit length keeps the composite primary key
            // within MySQL's 3072-byte limit when the ids are uuids (varchar(255) each).
            PrimaryColumn({ type: 'varchar', length: 3 })(instance, 'currencyCode');
        }
    }
}
