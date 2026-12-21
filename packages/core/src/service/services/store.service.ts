import { Injectable } from '@nestjs/common';
import {
    CreateStoreInput,
    CurrencyCode,
    DeletionResponse,
    DeletionResult,
    LanguageCode,
    Permission,
    UpdateStoreInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Brackets, EntityManager, In, IsNull, Not, Repository } from 'typeorm';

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
import {
    CustomerBuyerTargetStrategy,
    CustomerGroupBuyerTargetStrategy,
} from '../../config/catalog/default-buyer-target-strategies';
import { ConfigService } from '../../config/config.service';
import { findTablesOwnedBy, findTablesWithStoreRecords } from '../../connection/owner-metadata';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { Listing, ListingStatus } from '../../entity/listing/listing.entity';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { Country } from '../../entity/region/country.entity';
import { Role } from '../../entity/role/role.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Session } from '../../entity/session/session.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { StoreLink } from '../../entity/store-link/store-link.entity';
import { STORE_STOCK_DEFAULTS } from '../../entity/store/store-stock-defaults';
import { Store, StoreGlobalCatalog } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CountryEvent } from '../../event-bus/events/country-event';
import { CustomerPoolEvent } from '../../event-bus/events/customer-pool-event';
import { ListingEvent } from '../../event-bus/events/listing-event';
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
import {
    CatalogLinkOwner,
    catalogLinkPropertiesOf,
    catalogLinksExist,
} from '../helpers/channel-enabled-checker/catalog-gates';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    deletePriceListsOfStores,
    removeMarketsFromPriceLists,
    writeBaseLists,
} from '../helpers/price-list/base-price-lists';
import { assertGlobalContext } from '../helpers/utils/assert-global-context';
import { isWriteConflict } from '../helpers/utils/is-write-conflict';
import { findMarketIdsWithOrders } from '../helpers/utils/market-deletion-guards';
import { isVisibleInStore } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';
import {
    assertSalesChannelValuesFree,
    saveWithSalesChannelValueErrors,
} from '../helpers/utils/sales-channel-values';

import { GlobalSettingsService } from './global-settings.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RoleService } from './role.service';

const TOKEN_CACHE_SIZE = 10_000;
const MISS_CACHE_SIZE = 1_000;

/**
 * The code of the Store, Market and SalesChannel which Vendure creates on a new install. Nothing
 * treats them differently from the ones created later.
 */
const FIRST_STORE_CODE = 'default-store';

/** The PriceList target types of the core BuyerTargetStrategies whose ids are accounts of a CustomerPool. */
function poolBuyerTargetTypes(): string[] {
    return [new CustomerGroupBuyerTargetStrategy().type, new CustomerBuyerTargetStrategy().type];
}

type CacheEntry<T> = { value: Promise<T>; expires: number; resolved?: boolean };

/**
 * @description
 * Options for {@link StoreService}`.findCovered()`.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface FindCoveredStoresOptions {
    /**
     * @description
     * Only the Stores in which the active user holds one of these permissions. Without it, any
     * permission counts.
     */
    permissions?: Permission[];
    /**
     * @description
     * Only the Store of the context, if it has one.
     */
    contextStoreOnly?: boolean;
    /**
     * @description
     * Only the Stores of this CustomerPool.
     */
    poolId?: ID;
    relations?: RelationPaths<Store>;
}

/**
 * @description
 * Contains methods relating to {@link Store} entities.
 *
 * A Store is created with its default Market and its default SalesChannel. On a new install,
 * the first Store, with its Market, SalesChannel and CustomerPool, is created when the server
 * starts.
 *
 * The Store, Markets and SalesChannels of a request are looked up on every request, so they are
 * cached per process, for `entityOptions.storeCacheTtl`.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
@Instrument()
export class StoreService {
    /**
     * Promises are cached so that concurrent misses share one query. Once resolved, unknown
     * tokens move to a smaller cache of their own, so that a flood of them cannot evict the known
     * ones.
     */
    private storeScopeCache = new Map<string, CacheEntry<RequestContextScope>>();
    private storeMarketsCache = new Map<string, CacheEntry<Market[]>>();
    private storeSalesChannelsCache = new Map<string, CacheEntry<SalesChannel[]>>();
    private salesChannelTokenCache = new Map<string, CacheEntry<SalesChannel | undefined>>();
    private salesChannelMissCache = new Map<string, CacheEntry<SalesChannel | undefined>>();
    private storeCountCache = new Map<string, CacheEntry<number>>();
    private onlyStoreCache = new Map<string, CacheEntry<ID | undefined>>();
    private sellerCache = new Map<string, CacheEntry<Seller | undefined>>();
    private sellerMissCache = new Map<string, CacheEntry<Seller | undefined>>();
    private catalogLinksCache = new Map<string, CacheEntry<boolean>>();
    private sellerStoreCache = new Map<string, CacheEntry<true | undefined>>();
    private sellerStoreMissCache = new Map<string, CacheEntry<true | undefined>>();
    /**
     * Transactions which have written a Store, Market or SalesChannel. They skip the cache entirely
     * until they end, because other requests may refill it from the committed data in the meantime.
     */
    private storeWriters = new WeakSet<EntityManager>();

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private globalSettingsService: GlobalSettingsService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private listQueryBuilder: ListQueryBuilder,
        private roleAssignmentService: RoleAssignmentService,
        private roleService: RoleService,
    ) {
        // The caches are also cleared synchronously by every write, but that happens before the
        // transaction commits. Events are published after the commit, so clearing again here drops
        // anything another request cached from the old data in the meantime.
        this.eventBus.ofType(StoreEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(MarketEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(SalesChannelEvent).subscribe(() => this.clearCache());
        // The cached Markets include their countries, and Markets and Sellers hold country codes
        this.eventBus.ofType(CountryEvent).subscribe(() => this.clearCache());
        // The cached Store scopes include the Store's CustomerPool
        this.eventBus.ofType(CustomerPoolEvent).subscribe(() => this.clearCache());
        // The Sellers of Admin API requests, which no other event changes
        this.eventBus.ofType(SellerEvent).subscribe(() => {
            this.sellerCache.clear();
            this.sellerMissCache.clear();
            this.clearSellerStoreCache();
        });
        // A Listing's status decides in which Stores its Seller sells
        this.eventBus.ofType(ListingEvent).subscribe(() => this.clearSellerStoreCache());
    }

    /**
     * When the app is bootstrapped, creates the first Store, with its Market, SalesChannel and
     * CustomerPool, if there is no Store. The server and the worker may start together on a new
     * database: the one which loses the race gets a write conflict, and carries on once the other
     * has created the Store.
     *
     * @internal
     */
    async initStores(): Promise<void> {
        const attempts = 3;
        for (let attempt = 1; ; attempt++) {
            try {
                await this.connection.rawConnection.transaction(manager => this.createFirstStore(manager));
                this.clearCache();
                return;
            } catch (e) {
                if (!isWriteConflict(e) || attempt === attempts) {
                    throw e;
                }
                if ((await this.connection.rawConnection.getRepository(Store).count()) > 0) {
                    this.clearCache();
                    return;
                }
            }
        }
    }

    private async createFirstStore(manager: EntityManager): Promise<void> {
        const storeRepository = manager.getRepository(Store);
        if ((await storeRepository.count()) > 0) {
            return;
        }
        const { defaultLanguageCode, defaultSalesChannelToken } = this.configService;
        const pool = await this.getOrCreateDefaultPool(manager);
        const store = await storeRepository.save(
            new Store({
                code: FIRST_STORE_CODE,
                poolId: pool.id,
                defaultLanguageCode,
                // The first Store of a new install sells the whole global catalog
                globalCatalog: StoreGlobalCatalog.ALL,
                trackInventory: STORE_STOCK_DEFAULTS.trackInventory,
                outOfStockThreshold: STORE_STOCK_DEFAULTS.outOfStockThreshold,
            }),
        );
        const market = await manager.getRepository(Market).save(
            new Market({
                storeId: store.id,
                code: FIRST_STORE_CODE,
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
                code: FIRST_STORE_CODE,
                token: defaultSalesChannelToken || generatePublicId(),
            }),
        );
        await storeRepository.update(store.id, {
            defaultMarketId: market.id,
            defaultSalesChannelId: salesChannel.id,
        });
        await writeBaseLists(manager, [store.id]);
    }

    private async getOrCreateDefaultPool(manager: EntityManager): Promise<CustomerPool> {
        const repository = manager.getRepository(CustomerPool);
        const existing = await repository.findOne({ where: { code: DEFAULT_CUSTOMER_POOL_CODE } });
        return existing ?? repository.save(new CustomerPool({ code: DEFAULT_CUSTOMER_POOL_CODE }));
    }

    /**
     * @description
     * Returns a page of the Stores which the active user covers: those in which they hold any
     * permission (or one of `options.permissions`), and every Store when they hold it globally.
     * A Seller assignment covers no Store. A global assignment is not expanded into the Stores: the
     * paging, the filter and the totals run in the database. A context with no active user, such
     * as that of a server-side task, covers every Store. With `options.poolId`, only the covered
     * Stores of that CustomerPool are returned.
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
        if (options.poolId != null) {
            qb.andWhere(`${qb.alias}.poolId = :poolId`, { poolId: options.poolId });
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
        options: Omit<FindCoveredStoresOptions, 'poolId'> = {},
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
     * `undefined` when they cover every Store. Use it to narrow a query of Store-keyed rows (for
     * example a Listing per Store) to the covered Stores without loading them.
     */
    async getCoveredStoreIds(
        ctx: RequestContext,
        options: Omit<FindCoveredStoresOptions, 'relations' | 'poolId'> = {},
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
     * Creates a Store with its default Market and its default SalesChannel, which take the
     * Store's code. Without a pool, the Store joins the default CustomerPool. Only a global context
     * may choose a pool.
     */
    async create(ctx: RequestContext, input: CreateStoreInput): Promise<Store> {
        this.assertStockSettingsNotNull(input);
        const pool = (await this.getInputCustomerPool(ctx, input.poolId)) ?? (await this.getDefaultPool(ctx));
        const defaultLanguageCode = input.defaultLanguageCode;
        const availableLanguageCodes = unique([defaultLanguageCode, ...(input.availableLanguageCodes ?? [])]);
        await this.assertLanguagesAvailable(ctx, availableLanguageCodes);
        const taxCountryCode = await this.validTaxCountryCode(ctx, input.taxCountryCode);
        // A new Store has no Zones of its own yet, so it takes global Zones only
        const defaultTaxZone = await this.getStoreZoneOrThrow(ctx, input.defaultTaxZoneId);
        const defaultShippingZone = await this.getStoreZoneOrThrow(ctx, input.defaultShippingZoneId);
        const token = input.token || generatePublicId();
        await assertSalesChannelValuesFree(this.connection, ctx, { token });

        const storeRepository = this.connection.getRepository(ctx, Store);
        const store = await storeRepository.save(
            new Store({
                code: input.code,
                poolId: pool.id,
                defaultLanguageCode,
                globalCatalog: input.globalCatalog
                    ? StoreGlobalCatalog[input.globalCatalog]
                    : StoreGlobalCatalog.SELECTED,
                trackInventory: input.trackInventory ?? STORE_STOCK_DEFAULTS.trackInventory,
                outOfStockThreshold: input.outOfStockThreshold ?? STORE_STOCK_DEFAULTS.outOfStockThreshold,
                customFields: (input as { customFields?: any }).customFields,
            }),
        );
        const market = await this.connection.getRepository(ctx, Market).save(
            new Market({
                storeId: store.id,
                code: input.code,
                currencyCode: input.currencyCode,
                defaultLanguageCode,
                availableLanguageCodes,
                pricesIncludeTax: input.pricesIncludeTax,
                taxCountryCode: taxCountryCode ?? null,
                defaultTaxZone,
                defaultShippingZone,
            }),
        );
        const salesChannel = await saveWithSalesChannelValueErrors({ storeId: store.id, token }, () =>
            this.connection
                .getRepository(ctx, SalesChannel)
                .save(new SalesChannel({ storeId: store.id, code: input.code, token })),
        );
        await storeRepository.update(store.id, {
            defaultMarketId: market.id,
            defaultSalesChannelId: salesChannel.id,
        });
        await this.customFieldRelationService.updateRelations(ctx, Store, input, store);
        await writeBaseLists(storeRepository.manager, [store.id]);
        // No assignment rows are written for the new Store: global assignments, such as
        // SuperAdmin, cover it at check time (see RoleAssignment).
        this.clearCache(ctx);
        const result = await assertFound(this.findOne(ctx, store.id));
        await this.eventBus.publish(new StoreEvent(ctx, result, 'created', input));
        await this.eventBus.publish(new MarketEvent(ctx, market, 'created'));
        await this.eventBus.publish(new SalesChannelEvent(ctx, salesChannel, 'created'));
        return result;
    }

    /**
     * @description
     * Updates a Store. Throws a ForbiddenError if the active user does not hold `UpdateStore` on
     * the Store. A SuperAdmin is exempt, and so is a RequestContext with no session. The token is
     * the token of the Store's default SalesChannel. The settings of the Store's Markets are
     * updated with the {@link MarketService}.
     */
    async update(ctx: RequestContext, input: UpdateStoreInput): Promise<Store> {
        // The permission is checked before the Store is looked up, so an unauthorized caller can't
        // tell which ids exist
        this.assertHasPermissionOnStore(ctx, input.id, [Permission.UpdateStore]);
        this.assertStockSettingsNotNull(input);
        const storeRepository = this.connection.getRepository(ctx, Store);
        const store = await storeRepository.findOne({ where: { id: input.id } });
        if (!store) {
            // The caller holds the permission on the id, so saying that it names no Store tells nothing
            throw new EntityNotFoundError('Store', input.id);
        }
        const pool = await this.getInputCustomerPool(ctx, input.poolId);
        if (pool) {
            await this.assertCustomerPoolCanChange(ctx, store.id, pool.id);
        }
        if (input.defaultLanguageCode) {
            await this.assertLanguagesAvailable(ctx, [input.defaultLanguageCode]);
        }
        const original = new Store(store);
        const { token, poolId, globalCatalog, ...rest } = input;
        patchEntity(store, rest);
        if (pool) {
            store.poolId = pool.id;
            store.pool = pool;
        }
        if (globalCatalog) {
            store.globalCatalog = StoreGlobalCatalog[globalCatalog];
        }
        await storeRepository.save(store, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Store, input, store);
        let updatedSalesChannel: SalesChannel | undefined;
        if (token) {
            updatedSalesChannel = await this.setDefaultSalesChannelToken(ctx, store, token);
        }
        this.clearCache(ctx);
        const result = await assertFound(this.findOne(ctx, store.id));
        await this.eventBus.publish(new StoreEvent(ctx, result, 'updated', input));
        if (updatedSalesChannel) {
            await this.eventBus.publish(
                new SalesChannelEvent(ctx, updatedSalesChannel, 'updated', {
                    id: updatedSalesChannel.id,
                    token,
                }),
            );
        }
        if (original.globalCatalog !== result.globalCatalog) {
            await this.eventBus.publish(new StoreGlobalCatalogEvent(ctx, result, original.globalCatalog));
        }
        const changedStockSettings: StoreStockSetting[] = (
            ['trackInventory', 'outOfStockThreshold'] as const
        ).filter(field => original[field] !== result[field]);
        if (changedStockSettings.length) {
            await this.eventBus.publish(new StoreStockSettingsEvent(ctx, result, changedStockSettings));
        }
        return result;
    }

    private async setDefaultSalesChannelToken(
        ctx: RequestContext,
        store: Store,
        token: string,
    ): Promise<SalesChannel | undefined> {
        const salesChannel = await this.getDefaultSalesChannel(ctx, store);
        if (salesChannel.token === token) {
            return;
        }
        await assertSalesChannelValuesFree(this.connection, ctx, { token }, salesChannel.id);
        salesChannel.token = token;
        await saveWithSalesChannelValueErrors({ token }, () =>
            this.connection.getRepository(ctx, SalesChannel).save(salesChannel, { reload: false }),
        );
        return salesChannel;
    }

    /**
     * @description
     * Deletes a Store with its Markets, SalesChannels and PriceLists. Throws a ForbiddenError if
     * the active user does not hold `DeleteStore` on the Store. A SuperAdmin is exempt, and so is
     * a RequestContext with no session.
     *
     * The only Store of the installation, and a Store which still owns entities or has placed
     * Orders or other Store records, is not deleted. Its carts and draft Orders are deleted with it.
     * The RoleAssignments in the Store are removed through
     * {@link RoleAssignmentService}`.removeAllAssignmentsOnScope()` before the Store row goes, so
     * that a {@link RoleAssignmentEvent} is published and the affected Users' cached sessions are
     * evicted. The Roles the Store owns are deleted with it, each with a {@link RoleEvent}.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        this.assertHasPermissionOnStore(ctx, id, [Permission.DeleteStore]);
        const store = await this.connection.getEntityOrThrow(ctx, Store, id);
        const manager = this.connection.getRepository(ctx, Store).manager;
        const otherStore = await this.connection.getRepository(ctx, Store).findOne({
            where: { id: Not(id) },
            select: { id: true },
            order: { id: 'ASC' },
        });
        if (!otherStore) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-only-store'),
            };
        }
        // The owner foreign keys use NO ACTION, so a Store which still owns entities cannot be
        // deleted. Its PriceLists are deleted with it, and so are its Roles, below.
        const ownedTables = await findTablesOwnedBy(manager, { kind: 'store', storeId: id }, [
            PriceList,
            Promotion,
            ShippingMethod,
            Role,
        ]);
        // Soft-deleted Promotions and ShippingMethods do not block the deletion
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
        // Store records (see StoreRecordColumns) reference the Store with RESTRICT. Placed Orders
        // keep their Store; carts and draft Orders, which can no longer be completed, are deleted
        // with it.
        const recordTables = await findTablesWithStoreRecords(manager, id, [Order]);
        const hasPlacedOrders = await this.ordersOfStore(ctx, id)
            .andWhere('order.orderPlacedAt IS NOT NULL')
            .getExists();
        if (hasPlacedOrders) {
            recordTables.push(this.connection.getRepository(ctx, Order).metadata.tableName);
        }
        if (recordTables.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-store-with-records', {
                    ownerType: 'Store',
                    tables: recordTables.join(', '),
                }),
            };
        }

        // Soft-deleted rows can't be edited or reassigned, and are never global, so the oldest
        // other Store takes them over. This is after every check which can refuse the deletion.
        for (const entity of [Promotion, ShippingMethod]) {
            await this.connection
                .getRepository(ctx, entity)
                .update({ ownerStoreId: id, deletedAt: Not(IsNull()) }, { ownerStoreId: otherStore.id });
        }
        const deletedStore = new Store(store);
        const orders = await this.deleteUnplacedOrders(ctx, id);
        await this.connection.getRepository(ctx, Session).delete({ activeStoreId: id });
        await this.roleAssignmentService.removeAllAssignmentsOnScope(ctx, { kind: 'store', storeId: id });
        await this.roleService.deleteRolesOwnedByStore(ctx, id);
        await this.connection.getRepository(ctx, Store).update(id, {
            defaultMarketId: null,
            defaultSalesChannelId: null,
        });
        await this.connection.getRepository(ctx, SalesChannel).delete({ storeId: id });
        const markets = await this.connection
            .getRepository(ctx, Market)
            .find({ where: { storeId: id }, select: { id: true } });
        await removeMarketsFromPriceLists(manager, {
            deleted: markets.map(m => m.id),
            exceptOwnerStoreIds: [id],
        });
        await this.connection.getRepository(ctx, Market).delete({ storeId: id });
        await deletePriceListsOfStores(manager, [id]);
        await this.connection.getRepository(ctx, Store).delete(id);
        this.clearCache(ctx);
        for (const order of orders) {
            await this.eventBus.publish(new OrderEvent(ctx, order, 'deleted'));
        }
        await this.eventBus.publish(new StoreEvent(ctx, deletedStore, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    /**
     * @description
     * Returns the Store with the given id, with its pool, its default Market (with its zones) and
     * its default SalesChannel (with its allowed Markets): the scope of a {@link RequestContext}
     * in the Store. A missing row is left out of the result, and a result with a missing row is
     * not cached.
     *
     * @internal
     */
    async getStoreScope(ctx: RequestContext | undefined, storeId: ID): Promise<RequestContextScope> {
        return this.cached(
            ctx,
            this.storeScopeCache,
            String(storeId),
            async manager => {
                // One after the other: the manager may hold a single connection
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
                // An incomplete scope is never cached: its rows may be written by a transaction
                // which has not committed yet, and a cached miss would hide them until the TTL
                // runs out.
                isCacheable: scope => !!(scope.store && scope.market && scope.salesChannel),
            },
        );
    }

    /**
     * @description
     * Returns the Markets of the Store, with their zones and countries, ordered by id. They are
     * read for every request which names a Market, so they are cached per process.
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
                    // The countries let a MarketResolutionStrategy pick a Market by country
                    relations: { defaultTaxZone: true, defaultShippingZone: true, countries: true },
                    order: { id: 'ASC' },
                }),
            { maxSize: TOKEN_CACHE_SIZE, isCacheable: markets => 0 < markets.length },
        );
    }

    /**
     * @description
     * Returns whether the Market excludes any Product or ProductVariant, or whether the
     * SalesChannel names any in its assortment list. The catalog gates are left out of a request's
     * SQL when they cannot hide anything, which this decides on every Shop API request, so it is
     * cached per process like the Store's Markets. The cache is cleared whenever a Market or
     * SalesChannel is written through its service, which also writes these lists.
     *
     * @internal
     */
    async hasCatalogLinks(
        ctx: RequestContext | undefined,
        owner: CatalogLinkOwner,
        ownerId: ID,
    ): Promise<boolean> {
        const properties = catalogLinkPropertiesOf(owner);
        return this.cached(
            ctx,
            this.catalogLinksCache,
            `${owner.name}:${String(ownerId)}`,
            manager => catalogLinksExist(manager, owner, ownerId, properties),
            { maxSize: TOKEN_CACHE_SIZE },
        );
    }

    /**
     * @description
     * Returns whether the Seller sells in the Store: whether it has an `APPROVED` Listing there.
     * A Seller's Admin API request is checked against it, so it is cached per process. The cache is
     * cleared when a Listing's status changes through the `ListingService`, and when a Seller or
     * Store is written. Another instance clears it only after `storeCacheTtl`, so a Listing paused
     * there keeps the Seller's access to the Store for up to that long.
     *
     * @internal
     */
    async sellerSellsInStore(ctx: RequestContext | undefined, sellerId: ID, storeId: ID): Promise<boolean> {
        const sells = await this.cached(
            ctx,
            this.sellerStoreCache,
            `${String(sellerId)}:${String(storeId)}`,
            // A miss is undefined rather than false, so that it goes to the bounded miss cache
            async manager =>
                (await manager.getRepository(Listing).exists({
                    where: { sellerId, storeId, status: ListingStatus.APPROVED },
                })) || undefined,
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.sellerStoreMissCache },
        );
        return sells === true;
    }

    /**
     * @description
     * Returns the SalesChannels of the Store, with their allowed Markets, ordered by id. They are
     * read for Shop API requests which send no token, so they are cached per process like the
     * Store's Markets.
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
     * Returns the SalesChannel which has the given token, with its allowed Markets, or undefined
     * if no SalesChannel has it. The results and the misses are cached per process.
     *
     * @internal
     */
    async getSalesChannelFromToken(
        ctx: RequestContext | undefined,
        token: string,
    ): Promise<SalesChannel | undefined> {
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
                return salesChannel?.token === token ? salesChannel : undefined;
            },
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.salesChannelMissCache },
        );
    }

    /**
     * @description
     * Returns the number of Stores. It is read for every context which names no Store (the
     * single-Store rule, see {@link RequestContextService}), so it is cached per process. The cache
     * is cleared whenever a Store is created or deleted. Another process (a worker, or another
     * server instance) sees a new count when its own cache expires, after
     * `entityOptions.storeCacheTtl`.
     *
     * @internal
     */
    async getStoreCount(ctx?: RequestContext): Promise<number> {
        return this.cached(ctx, this.storeCountCache, 'count', manager =>
            manager.getRepository(Store).count(),
        );
    }

    /**
     * @description
     * Returns the id of the only Store, or undefined when there are none or several. It is read
     * for every context which names no Store (the single-Store rule, see
     * {@link RequestContextService}), so it is cached per process like the Store count.
     *
     * @internal
     */
    async getOnlyStoreId(ctx?: RequestContext): Promise<ID | undefined> {
        return this.cached(ctx, this.onlyStoreCache, 'only', async manager => {
            const stores = await manager
                .getRepository(Store)
                .find({ select: { id: true }, order: { id: 'ASC' }, take: 2 });
            return stores.length === 1 ? stores[0].id : undefined;
        });
    }

    /**
     * @description
     * Returns the Seller with the given id, or undefined if there is none. It is read for every
     * Admin API request in a Seller context, so it is cached per process like the Store scopes,
     * misses included, and the cache is cleared whenever a Seller is written through its service.
     * Each call returns a copy of the cached Seller.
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
        // A copy, so that a change to the Seller of one context does not reach the cache
        return seller && new Seller({ ...seller, customFields: { ...seller.customFields } });
    }

    /**
     * Clears the cached Store scopes, Markets, SalesChannels and Store count, after one of them was
     * written. With the context of the write, its transaction skips the caches until it ends.
     *
     * @internal
     */
    clearStoreCaches(ctx?: RequestContext) {
        this.clearCache(ctx);
    }

    /**
     * @description
     * Brings the Store's base PriceLists in line with its Markets, after a Market was created,
     * changed or deleted: the Store has a base list for each currency of its Markets, with the
     * Markets' `pricesIncludeTax`.
     *
     * @internal
     */
    async syncStoreWithMarkets(ctx: RequestContext, storeId: ID): Promise<void> {
        await writeBaseLists(this.connection.getRepository(ctx, Store).manager, [storeId]);
        this.clearCache(ctx);
    }

    /**
     * @description
     * Of the given Markets, those which have Orders. Such a Market can't be deleted, and its
     * currency can't change: its Orders are priced in it, in their own currency.
     *
     * @internal
     */
    async marketsWithOrders(ctx: RequestContext, markets: Market[]): Promise<Market[]> {
        const idsWithOrders = await findMarketIdsWithOrders(
            this.connection,
            ctx,
            markets.map(m => m.id),
        );
        return markets.filter(m => idsWithOrders.some(id => idsAreEqual(id, m.id)));
    }

    /**
     * The tax country is stored as a code, with no foreign key, so it is checked to be the code of
     * a country Region. `null` or an empty string clears it, and `undefined` leaves it unchanged.
     * The MarketService checks a Market's tax country with it too.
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
     * A Zone which the given Store may use: a global one, or one owned by that Store. When no
     * `storeId` is given (as for a new Store), only global Zones are allowed.
     *
     * @internal
     */
    async getStoreZoneOrThrow(ctx: RequestContext, zoneId: ID, storeId?: ID): Promise<Zone> {
        const zone = await this.connection.getEntityOrThrow(ctx, Zone, zoneId);
        if (!isVisibleInStore(zone, storeId)) {
            throw new UserInputError('error.zone-owner-mismatch', { zoneName: zone.name });
        }
        return zone;
    }

    /**
     * A query of the Orders of the Store, or of one of its Markets.
     */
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

    /**
     * Deletes the Orders of the Store which were never placed, such as carts and draft Orders,
     * after removing them from the Sessions whose active Order they are, as
     * `OrderService.deleteOrder()` does. Their lines and other parts are deleted with them. They
     * are deleted in batches, which stays within the bound parameter limit of the database.
     */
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

    /**
     * A Store may only be modified by a user who holds the required permission on that particular
     * Store, see GHSA-22x4-937q-5fr5.
     *
     * A SuperAdmin is exempt. A RequestContext with no session is skipped, because it belongs to
     * an internal server-side call. With the default AuthGuard an unauthenticated API request
     * cannot reach this point. Note that the skip fails open: a custom
     * EntityAccessControlStrategy which admits sessionless requests would bypass this check.
     */
    private assertHasPermissionOnStore(ctx: RequestContext, storeId: ID, permissions: Permission[]) {
        if (!ctx.session?.user) {
            return;
        }
        if (ctx.userHasPermissions([Permission.SuperAdmin])) {
            return;
        }
        if (
            !permissions.some(permission => ctx.userHasPermissions([permission], { kind: 'store', storeId }))
        ) {
            throw new ForbiddenError();
        }
    }

    /**
     * The stock settings are nullable in the GraphQL inputs, so that they can be omitted, but not
     * in the database: `patchEntity()` would write a `null` and the save would fail on the NOT
     * NULL constraint.
     */
    private assertStockSettingsNotNull(input: CreateStoreInput | UpdateStoreInput) {
        for (const field of ['trackInventory', 'outOfStockThreshold'] as const) {
            if (input[field] === null) {
                throw new UserInputError('error.store-stock-setting-cannot-be-null', { field });
            }
        }
    }

    private async assertLanguagesAvailable(ctx: RequestContext, languageCodes: LanguageCode[]) {
        const { availableLanguages } = await this.globalSettingsService.getSettings(ctx);
        const missing = languageCodes.find(code => !availableLanguages.includes(code));
        if (missing) {
            throw new UserInputError('error.market-language-not-available', { languageCode: missing });
        }
    }

    /**
     * The CustomerPool named by a Store input, if any. A pool is shared by Stores, so only a
     * global context may choose one.
     */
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

    private async getDefaultPool(ctx: RequestContext): Promise<CustomerPool> {
        return this.getOrCreateDefaultPool(this.connection.getRepository(ctx, CustomerPool).manager);
    }

    /**
     * The Customers and Orders of a Store belong to the accounts of its CustomerPool, so a Store
     * which has either, soft-deleted Customers included, cannot be moved to another pool. Nor can
     * a Store which links other accounts of the pool (see {@link StoreLink}), or whose PriceLists
     * target the pool's Customers or CustomerGroups.
     */
    private async assertCustomerPoolCanChange(ctx: RequestContext, storeId: ID, newPoolId: ID) {
        const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id: storeId } });
        if (store && idsAreEqual(store.poolId, newPoolId)) {
            return;
        }
        const customerCount = await this.connection
            .getRepository(ctx, CustomerStore)
            .count({ where: { storeId } });
        const orderCount = await this.ordersOfStore(ctx, storeId).getCount();
        if (customerCount || orderCount) {
            throw new UserInputError('error.customer-pool-change-with-data', { customerCount, orderCount });
        }
        const manager = this.connection.getRepository(ctx, Store).manager;
        const linkTables: string[] = [];
        for (const metadata of manager.connection.entityMetadatas) {
            const isLink =
                metadata.tableType !== 'entity-child' &&
                metadata.tableType !== 'view' &&
                metadata.target !== CustomerStore &&
                metadata.inheritanceTree.includes(StoreLink);
            if (isLink && (await manager.getRepository(metadata.target).exists({ where: { storeId } }))) {
                linkTables.push(metadata.tableName);
            }
        }
        const hasPoolTargets = await this.connection
            .getRepository(ctx, PriceListTarget)
            .createQueryBuilder('target')
            .innerJoin('target.priceList', 'priceList')
            .where('priceList.ownerStoreId = :storeId', { storeId })
            .andWhere('target.type IN (:...types)', { types: poolBuyerTargetTypes() })
            .getExists();
        if (hasPoolTargets) {
            linkTables.push(this.connection.getRepository(ctx, PriceListTarget).metadata.tableName);
        }
        if (linkTables.length) {
            throw new UserInputError('error.customer-pool-change-with-pool-references', {
                tables: linkTables.join(', '),
            });
        }
    }

    /**
     * Cached entries are shared by every request in the process, so they are loaded outside of
     * any transaction. A caller inside a transaction still uses a loaded cached value, but on a
     * miss it loads through its own transaction and does not store the result, so it does not wait
     * for a second pool connection while holding one. The shared cache is filled in the background
     * instead. A transaction which has written a Store, Market or SalesChannel skips the cache
     * entirely, so it always sees its own writes and never shares them with other requests.
     *
     * Loads go to the manager directly rather than through
     * `TransactionalConnection.getRepository(ctx)`, because resolving a request's scope is not
     * subject to the {@link EntityAccessControlStrategy}, and the result must not depend on whether
     * the cache was warm. They also read from the master, so that replica lag right after a write
     * is not cached for the whole TTL.
     */
    private cached<T>(
        ctx: RequestContext | undefined,
        cache: Map<string, CacheEntry<T>>,
        key: string,
        load: (manager: EntityManager) => Promise<T>,
        options: {
            maxSize?: number;
            missCache?: Map<string, CacheEntry<T>>;
            /** A loaded value for which this returns false is not kept in the cache. */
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
                // A load still in flight needs a second pool connection, so waiting for it while
                // holding the transaction's connection could exhaust the pool
                return cachedHit.resolved ? cachedHit.value : load(transactionManager);
            }
            const cachedMiss = missCache?.get(key);
            if (!cachedMiss || now >= cachedMiss.expires) {
                // Fill the shared cache in the background, so that callers which only ever run
                // inside a transaction do not query the database on every call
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
            expires: now + this.configService.entityOptions.storeCacheTtl,
        };
        this.setBounded(cache, key, entry, maxSize);
        entry.value.then(
            result => {
                entry.resolved = true;
                // Only this load's own entry is dropped, never one a later load has stored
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
            // Evicts the oldest insertion rather than the least recently used entry
            cache.delete(cache.keys().next().value as string);
        }
        cache.set(key, value);
    }

    private clearCache(ctx?: RequestContext) {
        const transactionManager: EntityManager | undefined = ctx && (ctx as any)[TRANSACTION_MANAGER_KEY];
        if (transactionManager) {
            this.storeWriters.add(transactionManager);
        }
        this.storeScopeCache.clear();
        this.storeMarketsCache.clear();
        this.storeSalesChannelsCache.clear();
        this.salesChannelTokenCache.clear();
        this.salesChannelMissCache.clear();
        this.storeCountCache.clear();
        this.onlyStoreCache.clear();
        this.sellerCache.clear();
        this.sellerMissCache.clear();
        this.catalogLinksCache.clear();
        this.clearSellerStoreCache();
    }

    private clearSellerStoreCache() {
        this.sellerStoreCache.clear();
        this.sellerStoreMissCache.clear();
    }
}
