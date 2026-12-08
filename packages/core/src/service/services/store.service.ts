import { Injectable } from '@nestjs/common';
import {
    CreateStoreInput,
    CurrencyCode,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateStoreInput,
} from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Brackets, EntityManager, In, IsNull, Not } from 'typeorm';

import { RequestContext, RequestContextScope } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { DEFAULT_CUSTOMER_POOL_CODE, TRANSACTION_MANAGER_KEY } from '../../common/constants';
import {
    EntityNotFoundError,
    ForbiddenError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
import { generatePublicId } from '../../common/generate-public-id';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { isWriteConflict } from '../../connection/is-write-conflict';
import { findTablesOwnedBy, findTablesWithStoreRecords } from '../../connection/owner-metadata';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { Country } from '../../entity/region/country.entity';
import { Role } from '../../entity/role/role.entity';
import { SalesChannel, SalesChannelAssortment } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Session } from '../../entity/session/session.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { Store, StoreGlobalCatalog } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CustomerPoolEvent } from '../../event-bus/events/customer-pool-event';
import { MarketEvent } from '../../event-bus/events/market-event';
import { OrderEvent } from '../../event-bus/events/order-event';
import { SalesChannelEvent } from '../../event-bus/events/sales-channel-event';
import { SellerEvent } from '../../event-bus/events/seller-event';
import { StoreEvent } from '../../event-bus/events/store-event';
import { StoreGlobalCatalogEvent } from '../../event-bus/events/store-global-catalog-event';
import {
    StoreStockSetting,
    StoreStockSettingsEvent,
} from '../../event-bus/events/store-stock-settings-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    deletePriceListsOfStores,
    removeMarketsFromPriceLists,
    writeBaseLists,
} from '../helpers/price-list/base-price-lists';
import { assertGlobalContext } from '../helpers/utils/assert-global-context';
import { isVisibleInStore } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';
import { assertSalesChannelValuesFree } from '../helpers/utils/sales-channel-values';

import { GlobalSettingsService } from './global-settings.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RoleService } from './role.service';

const TOKEN_CACHE_SIZE = 10_000;
const MISS_CACHE_SIZE = 1_000;

type CacheEntry<T> = { value: Promise<T>; expires: number; resolved?: boolean };

/**
 * A SalesChannel found by its token, with the Store it belongs to.
 *
 * @internal
 */
export interface SalesChannelOfToken {
    store: Store;
    salesChannel: SalesChannel;
}

/**
 * @description
 * Options of {@link StoreService}.findCovered().
 *
 * @docsCategory services
 * @docsPage StoreService
 * @since 4.0.0
 */
export interface FindCoveredStoresOptions {
    /**
     * Only the Stores in which the active user holds one of these permissions, or every Store
     * if they hold one globally. By default, any permission covers a Store.
     */
    permissions?: Permission[];
    /**
     * In a context in a Store, only that Store. By default, the context's scope does not narrow
     * the list.
     */
    contextStoreOnly?: boolean;
    relations?: RelationPaths<Store>;
}

/**
 * @description
 * Contains methods relating to {@link Store} entities.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
@Instrument()
export class StoreService {
    private storeCountCache = new Map<string, CacheEntry<number>>();
    private salesChannelCountCache = new Map<string, CacheEntry<number>>();
    private defaultStoreCache = new Map<string, CacheEntry<Store | undefined>>();
    private onlyStoreCache = new Map<string, CacheEntry<Store | undefined>>();
    private onlySalesChannelCache = new Map<string, CacheEntry<SalesChannelOfToken | undefined>>();
    private storeScopeCache = new Map<string, CacheEntry<RequestContextScope>>();
    private storeMarketsCache = new Map<string, CacheEntry<Market[]>>();
    private storeSalesChannelsCache = new Map<string, CacheEntry<SalesChannel[]>>();
    private salesChannelTokenCache = new Map<string, CacheEntry<SalesChannelOfToken | undefined>>();
    private salesChannelMissCache = new Map<string, CacheEntry<SalesChannelOfToken | undefined>>();
    private sellerCache = new Map<string, CacheEntry<Seller | undefined>>();
    private sellerMissCache = new Map<string, CacheEntry<Seller | undefined>>();
    /**
     * Transactions which have created, updated or deleted a Store, Market, SalesChannel or
     * CustomerPool. They skip the cache until they end, because other requests may refill it from
     * committed data in the meantime.
     */
    private storeWriters = new WeakSet<EntityManager>();

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private globalSettingsService: GlobalSettingsService,
        private listQueryBuilder: ListQueryBuilder,
        private roleAssignmentService: RoleAssignmentService,
        private roleService: RoleService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
    ) {
        this.eventBus.ofType(StoreEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(MarketEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(SalesChannelEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(CustomerPoolEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(SellerEvent).subscribe(() => {
            this.sellerCache.clear();
            this.sellerMissCache.clear();
        });
    }

    /**
     * When the app is bootstrapped, ensure the first Store, its CustomerPool, its default Market,
     * its default SalesChannel and its base PriceList exist.
     *
     * @internal
     */
    async initStores(): Promise<void> {
        const attempts = 3;
        for (let attempt = 1; ; attempt++) {
            try {
                await this.connection.rawConnection.transaction(manager => this.writeDefaultStore(manager));
                this.clearCache();
                return;
            } catch (e) {
                if (!isWriteConflict(e) || attempt === attempts) {
                    throw e;
                }
                const existing = await this.connection.rawConnection
                    .getRepository(Store)
                    .count();
                if (existing > 0) {
                    this.clearCache();
                    return;
                }
            }
        }
    }

    private async writeDefaultStore(manager: EntityManager): Promise<void> {
        const { defaultChannelToken, defaultLanguageCode } = this.configService;
        const storeRepo = manager.getRepository(Store);
        const existingCount = await storeRepo.count();
        if (existingCount > 0) {
            if (defaultChannelToken) {
                const defaultStore = await storeRepo.findOne({
                    where: { code: DEFAULT_CHANNEL_CODE },
                    select: { id: true, defaultSalesChannelId: true },
                });
                if (defaultStore?.defaultSalesChannelId != null) {
                    const scRepo = manager.getRepository(SalesChannel);
                    const sc = await scRepo.findOne({ where: { id: defaultStore.defaultSalesChannelId } });
                    if (sc && sc.token !== defaultChannelToken) {
                        sc.token = defaultChannelToken;
                        await scRepo.save(sc, { reload: false });
                    }
                }
            }
            return;
        }

        const pool = await this.getOrCreateDefaultPool(manager);
        const store = await storeRepo.save(
            new Store({
                code: DEFAULT_CHANNEL_CODE,
                poolId: pool.id,
                defaultLanguageCode,
                globalCatalog: StoreGlobalCatalog.ALL,
                trackInventory: true,
                outOfStockThreshold: 0,
            }),
        );
        const market = await manager.getRepository(Market).save(
            new Market({
                storeId: store.id,
                code: DEFAULT_CHANNEL_CODE,
                currencyCode: CurrencyCode.USD,
                defaultLanguageCode,
                availableLanguageCodes: [defaultLanguageCode],
                pricesIncludeTax: false,
                taxCountryCode: null,
            }),
        );
        const salesChannel = await manager.getRepository(SalesChannel).save(
            new SalesChannel({
                storeId: store.id,
                code: DEFAULT_CHANNEL_CODE,
                token: defaultChannelToken || generatePublicId(),
                defaultMarketId: market.id,
                assortment: SalesChannelAssortment.ALL_EXCEPT,
            }),
        );
        await storeRepo.update(store.id, {
            defaultMarketId: market.id,
            defaultSalesChannelId: salesChannel.id,
        });
        await writeBaseLists(manager, [store.id]);
    }

    private async getOrCreateDefaultPool(manager: EntityManager): Promise<CustomerPool> {
        const repo = manager.getRepository(CustomerPool);
        const existing = await repo.findOne({ where: { code: DEFAULT_CUSTOMER_POOL_CODE } });
        if (existing) {
            return existing;
        }
        return repo.save(new CustomerPool({ code: DEFAULT_CUSTOMER_POOL_CODE }));
    }

    /**
     * @description
     * Returns a page of the Stores which the active user covers: those in which they hold any
     * permission (or one of `options.permissions`), and every Store when they hold it globally.
     */
    async findCovered(
        ctx: RequestContext,
        listOptions?: ListQueryOptions<Store>,
        options: FindCoveredStoresOptions = {},
    ): Promise<PaginatedList<Store>> {
        const qb = this.listQueryBuilder.build(Store, listOptions, {
            ctx,
            relations: options.relations ?? [],
        });
        const storeIds = await this.getCoveredStoreIds(ctx, options);
        if (storeIds) {
            if (storeIds.length) {
                qb.andWhere(`${qb.alias}.id IN (:...coveredStoreIds)`, { coveredStoreIds: storeIds });
            } else {
                qb.andWhere('1 = 0');
            }
        }
        const [items, totalItems] = await qb.getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Returns the Store if the active user covers it, as findCovered() decides.
     */
    async findOne(
        ctx: RequestContext,
        id: ID,
        options: FindCoveredStoresOptions = {},
    ): Promise<Store | undefined> {
        const storeIds = await this.getCoveredStoreIds(ctx, options);
        if (storeIds && !storeIds.some(storeId => idsAreEqual(storeId, id))) {
            return undefined;
        }
        const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id } });
        return store ?? undefined;
    }

    /**
     * @description
     * Returns the ids of the Stores which the active user covers, as findCovered() decides, or
     * `undefined` when they cover every Store.
     */
    async getCoveredStoreIds(
        ctx: RequestContext,
        options: Omit<FindCoveredStoresOptions, 'relations'> = {},
    ): Promise<ID[] | undefined> {
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, options.permissions);
        let storeIds: ID[] | undefined = visible && !visible.all ? visible.storeIds : undefined;
        if (options.contextStoreOnly && ctx.store) {
            const contextStoreId = ctx.store.id;
            storeIds = (storeIds ?? [contextStoreId]).filter(id => idsAreEqual(id, contextStoreId));
        }
        return storeIds;
    }

    /**
     * @description
     * Returns the Store's default Market.
     */
    async getDefaultMarket(ctx: RequestContext, store: Store): Promise<Market> {
        if (store.defaultMarketId == null) {
            throw new InternalServerError('error.store-has-no-default-market');
        }
        return this.connection.getEntityOrThrow(ctx, Market, store.defaultMarketId);
    }

    /**
     * @description
     * Returns the Store's default SalesChannel.
     */
    async getDefaultSalesChannel(ctx: RequestContext, store: Store): Promise<SalesChannel> {
        if (store.defaultSalesChannelId == null) {
            throw new InternalServerError('error.store-has-no-default-sales-channel');
        }
        return this.connection.getEntityOrThrow(ctx, SalesChannel, store.defaultSalesChannelId);
    }

    /**
     * @description
     * Returns the first/default Store of the installation (preferring `DEFAULT_CHANNEL_CODE`,
     * otherwise the oldest Store by id).
     */
    async getDefaultStore(ctx?: RequestContext): Promise<Store> {
        const defaultStore = await this.cached(ctx, this.defaultStoreCache, 'default', async manager => {
            const repo = manager.getRepository(Store);
            const byCode = await repo.findOne({
                where: { code: DEFAULT_CHANNEL_CODE },
                relations: { pool: true },
            });
            if (byCode) {
                return byCode;
            }
            const [first] = await repo.find({
                relations: { pool: true },
                order: { id: 'ASC' },
                take: 1,
            });
            return first;
        });
        if (!defaultStore) {
            throw new InternalServerError('error.default-channel-not-found');
        }
        return defaultStore;
    }

    /**
     * Returns the sole Store when the installation has exactly one Store, or `undefined` otherwise.
     *
     * @internal
     */
    async getOnlyStore(ctx?: RequestContext): Promise<Store | undefined> {
        const count = await this.getStoreCount(ctx);
        if (count !== 1) {
            return undefined;
        }
        return this.cached(ctx, this.onlyStoreCache, 'only', async manager => {
            const stores = await manager.getRepository(Store).find({
                relations: { pool: true },
                order: { id: 'ASC' },
                take: 2,
            });
            return stores.length === 1 ? stores[0] : undefined;
        });
    }

    /**
     * Returns the sole SalesChannel and its Store when the installation has exactly one SalesChannel,
     * or `undefined` otherwise.
     *
     * @internal
     */
    async getOnlySalesChannel(ctx?: RequestContext): Promise<SalesChannelOfToken | undefined> {
        const count = await this.getSalesChannelCount(ctx);
        if (count !== 1) {
            return undefined;
        }
        return this.cached(ctx, this.onlySalesChannelCache, 'only', async manager => {
            const salesChannels = await manager.getRepository(SalesChannel).find({
                relations: { allowedMarkets: true },
                order: { id: 'ASC' },
                take: 2,
            });
            if (salesChannels.length !== 1) {
                return undefined;
            }
            const salesChannel = salesChannels[0];
            const store = await manager
                .getRepository(Store)
                .findOne({ where: { id: salesChannel.storeId }, relations: { pool: true } });
            return store ? { store, salesChannel } : undefined;
        });
    }

    /**
     * @description
     * Returns the Store, its default Market and its default SalesChannel, with the Store's pool,
     * the Market's zones and the SalesChannel's allowed Markets. Cached per process.
     *
     * @internal
     */
    async getStoreScope(ctx: RequestContext | undefined, storeId: ID): Promise<RequestContextScope> {
        return this.cached(
            ctx,
            this.storeScopeCache,
            String(storeId),
            async manager => {
                const store = await manager
                    .getRepository(Store)
                    .findOne({ where: { id: storeId }, relations: { pool: true } });
                const market =
                    store?.defaultMarketId != null
                        ? await manager.getRepository(Market).findOne({
                              where: { id: store.defaultMarketId, storeId: store.id },
                              relations: { defaultTaxZone: true, defaultShippingZone: true },
                          })
                        : null;
                const salesChannel =
                    store?.defaultSalesChannelId != null
                        ? await manager.getRepository(SalesChannel).findOne({
                              where: { id: store.defaultSalesChannelId, storeId: store.id },
                              relations: { allowedMarkets: true },
                          })
                        : null;
                return {
                    store: store ?? undefined,
                    market: market ?? undefined,
                    salesChannel: salesChannel ?? undefined,
                };
            },
            {
                maxSize: TOKEN_CACHE_SIZE,
                isCacheable: scope => !!(scope.store && scope.market && scope.salesChannel),
            },
        );
    }

    /**
     * @description
     * Returns the Markets of the Store, with their zones and countries, ordered by id. Cached per process.
     *
     * @internal
     */
    async getStoreMarkets(ctx: RequestContext | undefined, storeId: ID): Promise<Market[]> {
        return this.cached(
            ctx,
            this.storeMarketsCache,
            String(storeId),
            manager =>
                manager.getRepository(Market).find({
                    where: { storeId },
                    relations: { defaultTaxZone: true, defaultShippingZone: true, countries: true },
                    order: { id: 'ASC' },
                }),
            { maxSize: TOKEN_CACHE_SIZE, isCacheable: markets => 0 < markets.length },
        );
    }

    /**
     * @description
     * Returns the SalesChannels of the Store, with their allowed Markets, ordered by id. Cached per process.
     *
     * @internal
     */
    async getStoreSalesChannels(ctx: RequestContext | undefined, storeId: ID): Promise<SalesChannel[]> {
        return this.cached(
            ctx,
            this.storeSalesChannelsCache,
            String(storeId),
            manager =>
                manager.getRepository(SalesChannel).find({
                    where: { storeId },
                    relations: { allowedMarkets: true },
                    order: { id: 'ASC' },
                }),
            { maxSize: TOKEN_CACHE_SIZE, isCacheable: salesChannels => 0 < salesChannels.length },
        );
    }

    /**
     * @description
     * Returns the SalesChannel which has the given token, with its allowed Markets, and the Store
     * it belongs to. Returns undefined if no SalesChannel has the exact token. Cached per process.
     *
     * @internal
     */
    async getSalesChannelFromToken(
        ctx: RequestContext | undefined,
        token: string,
    ): Promise<SalesChannelOfToken | undefined> {
        if (!token) {
            return undefined;
        }
        return this.cached(
            ctx,
            this.salesChannelTokenCache,
            token,
            async manager => {
                const salesChannel = await manager
                    .getRepository(SalesChannel)
                    .findOne({ where: { token }, relations: { allowedMarkets: true } });
                // The database collation may be case-insensitive (e.g. MySQL), but tokens must match exactly
                if (salesChannel?.token !== token) {
                    return undefined;
                }
                const store = await manager
                    .getRepository(Store)
                    .findOne({ where: { id: salesChannel.storeId }, relations: { pool: true } });
                return store ? { store, salesChannel } : undefined;
            },
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.salesChannelMissCache },
        );
    }

    /**
     * @description
     * Returns the number of Stores in the installation. Cached per process.
     *
     * @internal
     */
    async getStoreCount(ctx?: RequestContext): Promise<number> {
        return this.cached(ctx, this.storeCountCache, 'count', manager => manager.getRepository(Store).count());
    }

    /**
     * @description
     * Returns the number of SalesChannels in the installation. Cached per process.
     *
     * @internal
     */
    async getSalesChannelCount(ctx?: RequestContext): Promise<number> {
        return this.cached(ctx, this.salesChannelCountCache, 'count', manager =>
            manager.getRepository(SalesChannel).count(),
        );
    }

    /**
     * @description
     * Returns a copy of the Seller with the given id, or undefined if none exists. Cached per process.
     *
     * @internal
     */
    async getSellerOfContext(ctx: RequestContext | undefined, sellerId: ID): Promise<Seller | undefined> {
        const seller = await this.cached(
            ctx,
            this.sellerCache,
            String(sellerId),
            manager =>
                manager
                    .getRepository(Seller)
                    .findOne({ where: { id: sellerId } })
                    .then(result => result ?? undefined),
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.sellerMissCache },
        );
        return seller && new Seller({ ...seller, customFields: { ...seller.customFields } });
    }

    /**
     * Clears the cached Stores, Markets, SalesChannels and counts.
     *
     * @internal
     */
    clearStoreCaches(ctx?: RequestContext) {
        this.clearCache(ctx);
    }

    /**
     * @description
     * Brings the Store's base PriceLists in line with its Markets after a Market was created,
     * updated or deleted, and clears the caches.
     *
     * @internal
     */
    async syncStoreWithMarkets(ctx: RequestContext, storeId: ID): Promise<void> {
        const manager = this.connection.getRepository(ctx, Store).manager;
        await writeBaseLists(manager, [storeId]);
        this.clearCache(ctx);
    }

    /**
     * @description
     * Of the given Markets, those which have Orders.
     *
     * @internal
     */
    async marketsWithOrders(ctx: RequestContext, markets: Market[]): Promise<Market[]> {
        if (!markets.length) {
            return [];
        }
        const rows = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .select('order.marketId', 'marketId')
            .where('order.marketId IN (:...marketIds)', { marketIds: markets.map(m => m.id) })
            .distinct(true)
            .getRawMany<{ marketId: ID }>();
        return markets.filter(m => rows.some(row => idsAreEqual(row.marketId, m.id)));
    }

    /**
     * Validates a tax country code against the Country table.
     * `null` or empty string clears it; `undefined` leaves it unchanged.
     *
     * @internal
     */
    async validTaxCountryCode(
        ctx: RequestContext,
        taxCountryCode?: string | null,
    ): Promise<string | null | undefined> {
        if (taxCountryCode === undefined) {
            return undefined;
        }
        if (!taxCountryCode) {
            return null;
        }
        const country = await this.connection
            .getRepository(ctx, Country)
            .findOne({ where: { code: taxCountryCode } });
        if (!country) {
            throw new UserInputError('error.tax-country-code-not-valid', { countryCode: taxCountryCode });
        }
        return taxCountryCode;
    }

    /**
     * @description
     * Creates a Store with its default Market, its default SalesChannel and its base PriceList.
     */
    async create(ctx: RequestContext, input: CreateStoreInput): Promise<Store> {
        this.assertStockSettingsNotNull(input);
        const customerPool = await this.getInputCustomerPool(ctx, input.poolId);
        const taxCountryCode = await this.validTaxCountryCode(ctx, input.taxCountryCode);
        const availableLanguageCodes = unique([
            input.defaultLanguageCode,
            ...(input.availableLanguageCodes ?? []),
        ]);
        await this.assertLanguagesAvailable(ctx, availableLanguageCodes);
        await assertSalesChannelValuesFree(this.connection, ctx, { token: input.token });
        const defaultTaxZone = input.defaultTaxZoneId
            ? await this.getDefaultZoneOrThrow(ctx, input.defaultTaxZoneId)
            : undefined;
        const defaultShippingZone = input.defaultShippingZoneId
            ? await this.getDefaultZoneOrThrow(ctx, input.defaultShippingZoneId)
            : undefined;

        const storeRepo = this.connection.getRepository(ctx, Store);
        const manager = storeRepo.manager;
        const pool = customerPool ?? (await this.getOrCreateDefaultPool(manager));
        const store = await storeRepo.save(
            new Store({
                code: input.code,
                poolId: pool.id,
                defaultLanguageCode: input.defaultLanguageCode,
                globalCatalog: input.globalCatalog
                    ? StoreGlobalCatalog[input.globalCatalog]
                    : StoreGlobalCatalog.SELECTED,
                trackInventory: input.trackInventory ?? true,
                outOfStockThreshold: input.outOfStockThreshold ?? 0,
                customFields: input.customFields,
            }),
        );
        const market = await this.connection.getRepository(ctx, Market).save(
            new Market({
                storeId: store.id,
                code: input.code,
                currencyCode: input.currencyCode,
                defaultLanguageCode: input.defaultLanguageCode,
                availableLanguageCodes,
                pricesIncludeTax: input.pricesIncludeTax,
                taxCountryCode: taxCountryCode ?? null,
                defaultTaxZone,
                defaultShippingZone,
            }),
        );
        const salesChannel = await this.connection.getRepository(ctx, SalesChannel).save(
            new SalesChannel({
                storeId: store.id,
                code: input.code,
                token: input.token,
                defaultMarketId: market.id,
                assortment: SalesChannelAssortment.ALL_EXCEPT,
            }),
        );
        await storeRepo.update(store.id, {
            defaultMarketId: market.id,
            defaultSalesChannelId: salesChannel.id,
        });
        await writeBaseLists(manager, [store.id]);
        await this.customFieldRelationService.updateRelations(ctx, Store, input, store);
        this.clearCache(ctx);
        const result = await assertFound(this.findOne(ctx, store.id));
        await this.eventBus.publish(new StoreEvent(ctx, result, 'created', input));
        await this.eventBus.publish(new MarketEvent(ctx, market, 'created'));
        await this.eventBus.publish(new SalesChannelEvent(ctx, salesChannel, 'created'));
        return result;
    }

    /**
     * @description
     * Updates a Store. Throws a ForbiddenError if the active user does not hold `UpdateStore`
     * (or `UpdateChannel`) on the target Store.
     */
    async update(ctx: RequestContext, input: UpdateStoreInput): Promise<Store> {
        this.assertHasPermissionOnStore(ctx, input.id, [Permission.UpdateStore, Permission.UpdateChannel]);
        this.assertStockSettingsNotNull(input);
        const storeRepo = this.connection.getRepository(ctx, Store);
        const store = await storeRepo.findOne({ where: { id: input.id } });
        if (!store) {
            throw new EntityNotFoundError('Store', input.id);
        }
        const customerPool = await this.getInputCustomerPool(ctx, input.poolId);
        if (customerPool) {
            await this.assertCustomerPoolCanChange(ctx, store.id, customerPool.id);
        }
        if (input.defaultLanguageCode) {
            await this.assertLanguagesAvailable(ctx, [input.defaultLanguageCode]);
        }
        const originalCode = store.code;
        const originalTrackInventory = store.trackInventory;
        const originalOutOfStockThreshold = store.outOfStockThreshold;
        const originalGlobalCatalog = store.globalCatalog;

        if (input.code && input.code !== originalCode) {
            await this.assertCodeFreeForMarket(ctx, store.id, input.code);
            await assertSalesChannelValuesFree(
                this.connection,
                ctx,
                { storeId: store.id, code: input.code },
                { exceptStoreDefaults: true },
            );
        }
        if (input.token) {
            const defaultSc =
                store.defaultSalesChannelId != null
                    ? await this.connection
                          .getRepository(ctx, SalesChannel)
                          .findOne({ where: { id: store.defaultSalesChannelId } })
                    : null;
            if (!defaultSc || defaultSc.token !== input.token) {
                await assertSalesChannelValuesFree(
                    this.connection,
                    ctx,
                    { storeId: store.id, token: input.token },
                    { exceptStoreDefaults: true },
                );
            }
        }

        const updatedStore = patchEntity(store, {
            code: input.code ?? undefined,
            defaultLanguageCode: input.defaultLanguageCode ?? undefined,
            poolId: customerPool ? customerPool.id : undefined,
            globalCatalog: input.globalCatalog ? StoreGlobalCatalog[input.globalCatalog] : undefined,
            trackInventory: input.trackInventory ?? undefined,
            outOfStockThreshold: input.outOfStockThreshold ?? undefined,
            customFields: input.customFields,
        });
        await storeRepo.save(updatedStore, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Store, input, updatedStore);

        if (store.defaultMarketId != null && (input.code || input.defaultLanguageCode)) {
            const marketRepo = this.connection.getRepository(ctx, Market);
            const defaultMarket = await marketRepo.findOne({ where: { id: store.defaultMarketId } });
            if (defaultMarket) {
                if (input.code && input.code !== originalCode) {
                    defaultMarket.code = input.code;
                }
                if (input.defaultLanguageCode) {
                    defaultMarket.defaultLanguageCode = input.defaultLanguageCode;
                    defaultMarket.availableLanguageCodes = unique([
                        input.defaultLanguageCode,
                        ...(defaultMarket.availableLanguageCodes ?? []),
                    ]);
                }
                await marketRepo.save(defaultMarket, { reload: false });
            }
        }
        if (store.defaultSalesChannelId != null && (input.code || input.token)) {
            const scRepo = this.connection.getRepository(ctx, SalesChannel);
            const defaultSc = await scRepo.findOne({ where: { id: store.defaultSalesChannelId } });
            if (defaultSc) {
                if (input.code && input.code !== originalCode) {
                    defaultSc.code = input.code;
                }
                if (input.token) {
                    defaultSc.token = input.token;
                }
                await scRepo.save(defaultSc, { reload: false });
            }
        }

        this.clearCache(ctx);
        const result = await assertFound(this.findOne(ctx, store.id));
        if (originalGlobalCatalog !== result.globalCatalog) {
            await this.eventBus.publish(new StoreGlobalCatalogEvent(ctx, result, originalGlobalCatalog));
        }
        const changedStockSettings: StoreStockSetting[] = [];
        if (result.trackInventory !== originalTrackInventory) {
            changedStockSettings.push('trackInventory');
        }
        if (result.outOfStockThreshold !== originalOutOfStockThreshold) {
            changedStockSettings.push('outOfStockThreshold');
        }
        if (changedStockSettings.length) {
            await this.eventBus.publish(new StoreStockSettingsEvent(ctx, result, changedStockSettings));
        }
        await this.eventBus.publish(new StoreEvent(ctx, result, 'updated', input));
        return result;
    }

    /**
     * @description
     * Deletes a Store with its Markets, SalesChannels and PriceLists. Refuses a Store that still
     * owns entities, has placed Orders, or is the default/last Store of the installation.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        this.assertHasPermissionOnStore(ctx, id, [Permission.DeleteStore, Permission.DeleteChannel]);
        const storeRepo = this.connection.getRepository(ctx, Store);
        const store = await this.connection.getEntityOrThrow(ctx, Store, id);
        if (store.code === DEFAULT_CHANNEL_CODE || (await storeRepo.count()) <= 1) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-default-channel'),
            };
        }

        const manager = storeRepo.manager;
        const ownedTables = await findTablesOwnedBy(manager, { kind: 'store', storeId: id }, [
            PriceList,
            Promotion,
            ShippingMethod,
            Role,
        ]);
        for (const entity of [Promotion, ShippingMethod]) {
            const repository = this.connection.getRepository(ctx, entity);
            if (await repository.count({ where: { ownerStoreId: id, deletedAt: IsNull() } })) {
                ownedTables.push(repository.metadata.tableName);
            }
        }
        if (ownedTables.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-owner-of-entities', {
                    ownerType: 'Store',
                    tables: ownedTables.join(', '),
                }),
            };
        }

        const recordTables = await findTablesWithStoreRecords(manager, id);
        if (recordTables.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-store-with-records', {
                    ownerType: 'Store',
                    tables: recordTables.join(', '),
                }),
            };
        }

        const hasPlacedOrders = await this.ordersOfStore(ctx, id)
            .andWhere('order.orderPlacedAt IS NOT NULL')
            .getExists();
        if (hasPlacedOrders) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-store-with-records', {
                    ownerType: 'Store',
                    tables: 'order',
                }),
            };
        }

        // Transfer soft-deleted Promotions & ShippingMethods to the default Store
        const fallbackStore = await storeRepo.findOne({
            where: { id: Not(id) },
            order: { id: 'ASC' },
            select: { id: true },
        });
        if (fallbackStore) {
            for (const entity of [Promotion, ShippingMethod]) {
                await this.connection
                    .getRepository(ctx, entity)
                    .update({ ownerStoreId: id, deletedAt: Not(IsNull()) }, { ownerStoreId: fallbackStore.id });
            }
        }

        const deletedStore = new Store(store);
        const orders = await this.deleteUnplacedOrders(ctx, id);
        await this.connection
            .getRepository(ctx, Session)
            .createQueryBuilder()
            .update(Session)
            .set({
                activeStoreId: null,
                activeMarketId: null,
                activeSalesChannelId: null,
            })
            .where({ activeStoreId: id })
            .execute();
        await this.roleAssignmentService.removeAllAssignmentsOnScope(ctx, { storeId: id });
        await this.roleService.deleteRolesOwnedByStore(ctx, id);

        const marketIds = (
            await manager.getRepository(Market).find({ where: { storeId: id }, select: { id: true } })
        ).map(m => m.id);
        await removeMarketsFromPriceLists(manager, { deleted: marketIds, exceptOwnerStoreIds: [id] });
        await deletePriceListsOfStores(manager, [id]);
        await storeRepo.update(id, { defaultMarketId: null, defaultSalesChannelId: null });
        await manager.getRepository(SalesChannel).delete({ storeId: id });
        await manager.getRepository(Market).delete({ storeId: id });
        store.defaultMarketId = null;
        store.defaultSalesChannelId = null;
        await storeRepo.remove(store);

        this.clearCache(ctx);
        for (const order of orders) {
            await this.eventBus.publish(new OrderEvent(ctx, order, 'deleted'));
        }
        await this.eventBus.publish(new StoreEvent(ctx, deletedStore, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    private assertHasPermissionOnStore(ctx: RequestContext, storeId: ID, permissions: Permission[]) {
        if (!ctx.session?.user) {
            return;
        }
        if (ctx.userHasPermissions([Permission.SuperAdmin])) {
            return;
        }
        if (!permissions.some(permission => ctx.userHasPermissions([permission], { storeId }))) {
            throw new ForbiddenError();
        }
    }

    private assertStockSettingsNotNull(input: CreateStoreInput | UpdateStoreInput) {
        for (const field of ['trackInventory', 'outOfStockThreshold'] as const) {
            if (input[field] === null) {
                throw new UserInputError('error.channel-stock-setting-cannot-be-null', { field });
            }
        }
    }

    private async getInputCustomerPool(
        ctx: RequestContext,
        poolId: ID | null | undefined,
    ): Promise<CustomerPool | undefined> {
        if (poolId == null) {
            return;
        }
        assertGlobalContext(ctx);
        return this.connection.getEntityOrThrow(ctx, CustomerPool, poolId);
    }

    private async assertCustomerPoolCanChange(ctx: RequestContext, storeId: ID, newPoolId: ID) {
        const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id: storeId } });
        if (store && idsAreEqual(store.poolId, newPoolId)) {
            return;
        }
        const customerCount = await this.connection
            .getRepository(ctx, CustomerStore)
            .count({ where: { storeId } });
        const orderCount = await this.connection.getRepository(ctx, Order).count({ where: { storeId } });
        if (customerCount || orderCount) {
            throw new UserInputError('error.customer-pool-change-with-data', { customerCount, orderCount });
        }
    }

    private async assertCodeFreeForMarket(ctx: RequestContext, storeId: ID, code: string) {
        const store = await this.connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: storeId }, select: { id: true, defaultMarketId: true } });
        const holder = await this.connection
            .getRepository(ctx, Market)
            .findOne({ where: { storeId, code }, select: { id: true } });
        if (holder && !idsAreEqual(holder.id, store?.defaultMarketId)) {
            throw new UserInputError('error.market-code-taken', { code });
        }
    }

    private async assertLanguagesAvailable(ctx: RequestContext, languageCodes: string[]) {
        const { availableLanguages } = await this.globalSettingsService.getSettings(ctx);
        const unavailable = languageCodes.find(code => !availableLanguages.includes(code as any));
        if (unavailable) {
            throw new UserInputError('error.market-language-not-available', { languageCode: unavailable });
        }
    }

    private async getDefaultZoneOrThrow(ctx: RequestContext, zoneId: ID, storeId?: ID): Promise<Zone> {
        const zone = await this.connection.getEntityOrThrow(ctx, Zone, zoneId);
        if (!isVisibleInStore(zone, storeId)) {
            throw new UserInputError('error.zone-owner-mismatch', { zoneName: zone.name });
        }
        return zone;
    }

    private ordersOfStore(ctx: RequestContext, storeId: ID) {
        const marketsOfStore = this.connection
            .getRepository(ctx, Market)
            .createQueryBuilder('market')
            .select('market.id')
            .where('market.storeId = :storeId')
            .getQuery();
        return this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .where(
                new Brackets(qb =>
                    qb
                        .where('order.storeId = :storeId', { storeId })
                        .orWhere(`order.marketId IN (${marketsOfStore})`),
                ),
            )
            .setParameter('storeId', storeId);
    }

    private async deleteUnplacedOrders(ctx: RequestContext, storeId: ID): Promise<Order[]> {
        const deleted: Order[] = [];
        for (;;) {
            const orders = await this.ordersOfStore(ctx, storeId)
                .andWhere('order.orderPlacedAt IS NULL')
                .orderBy('order.id', 'ASC')
                .take(500)
                .getMany();
            if (!orders.length) {
                return deleted;
            }
            const ids = orders.map(order => order.id);
            await this.connection
                .getRepository(ctx, Session)
                .update({ activeOrderId: In(ids) }, { activeOrderId: null as any });
            await this.connection.getRepository(ctx, Order).delete({ id: In(ids) });
            deleted.push(...orders);
        }
    }

    private cached<T>(
        ctx: RequestContext | undefined,
        cache: Map<string, CacheEntry<T>>,
        key: string,
        load: (manager: EntityManager) => Promise<T>,
        options: {
            maxSize?: number;
            missCache?: Map<string, CacheEntry<T>>;
            isCacheable?: (value: T) => boolean;
        } = {},
    ): Promise<T> {
        const { maxSize = Infinity, missCache, isCacheable } = options;
        const now = Date.now();
        const transactionManager: EntityManager | undefined = ctx && (ctx as any)[TRANSACTION_MANAGER_KEY];
        if (transactionManager) {
            if (this.storeWriters.has(transactionManager)) {
                return load(transactionManager);
            }
            const cachedHit = cache.get(key);
            if (cachedHit && now < cachedHit.expires) {
                return cachedHit.resolved ? cachedHit.value : load(transactionManager);
            }
            const cachedMiss = missCache?.get(key);
            if (!cachedMiss || now >= cachedMiss.expires) {
                void this.fill(cache, key, load, now, maxSize, missCache, isCacheable);
            }
            return load(transactionManager);
        }
        const hit = cache.get(key) ?? missCache?.get(key);
        if (hit && now < hit.expires) {
            return hit.value;
        }
        return this.fill(cache, key, load, now, maxSize, missCache, isCacheable);
    }

    private fill<T>(
        cache: Map<string, CacheEntry<T>>,
        key: string,
        load: (manager: EntityManager) => Promise<T>,
        now: number,
        maxSize: number,
        missCache?: Map<string, CacheEntry<T>>,
        isCacheable?: (value: T) => boolean,
    ): Promise<T> {
        cache.delete(key);
        missCache?.delete(key);
        const entry: CacheEntry<T> = {
            value: this.loadFromMaster(load),
            expires: now + this.configService.entityOptions.channelCacheTtl,
        };
        this.setBounded(cache, key, entry, maxSize);
        entry.value.then(
            result => {
                entry.resolved = true;
                if (isCacheable && !isCacheable(result) && cache.get(key) === entry) {
                    cache.delete(key);
                    return;
                }
                if (missCache && result == null && cache.get(key) === entry) {
                    cache.delete(key);
                    this.setBounded(missCache, key, entry, MISS_CACHE_SIZE);
                }
            },
            () => {
                if (cache.get(key) === entry) {
                    cache.delete(key);
                }
            },
        );
        return entry.value;
    }

    private async loadFromMaster<T>(load: (manager: EntityManager) => Promise<T>): Promise<T> {
        const queryRunner = this.connection.rawConnection.createQueryRunner('master');
        try {
            return await load(queryRunner.manager);
        } finally {
            await queryRunner.release();
        }
    }

    private setBounded<V>(cache: Map<string, V>, key: string, value: V, maxSize: number) {
        if (cache.size >= maxSize) {
            cache.delete(cache.keys().next().value as string);
        }
        cache.set(key, value);
    }

    /**
     * Clears the in-process Store, Market and SalesChannel caches. Used by tests and migration
     * rehearsals after modifying Store rows directly in SQL.
     *
     * @internal
     */
    clearCaches() {
        this.clearCache();
    }

    private clearCache(ctx?: RequestContext) {
        const transactionManager: EntityManager | undefined = ctx && (ctx as any)[TRANSACTION_MANAGER_KEY];
        if (transactionManager) {
            this.storeWriters.add(transactionManager);
        }
        this.storeCountCache.clear();
        this.salesChannelCountCache.clear();
        this.defaultStoreCache.clear();
        this.onlyStoreCache.clear();
        this.onlySalesChannelCache.clear();
        this.storeScopeCache.clear();
        this.storeMarketsCache.clear();
        this.storeSalesChannelsCache.clear();
        this.salesChannelTokenCache.clear();
        this.salesChannelMissCache.clear();
        this.sellerCache.clear();
        this.sellerMissCache.clear();
    }
}
