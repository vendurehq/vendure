import { Injectable } from '@nestjs/common';
import {
    CreateChannelInput,
    CreateChannelResult,
    CurrencyCode,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateChannelInput,
    UpdateChannelResult,
} from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID, PaginatedList, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Brackets, EntityManager, FindOptionsWhere, In, IsNull, Not, Repository } from 'typeorm';

import { RelationPaths } from '../../api';
import { RequestContext, RequestContextScope } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { ErrorResultUnion, isGraphQlErrorResult } from '../../common/error/error-result';
import {
    ChannelNotFoundError,
    EntityNotFoundError,
    ForbiddenError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
import { LanguageNotAvailableError } from '../../common/error/generated-graphql-admin-errors';
import { Instrument } from '../../common/instrument-decorator';
import { ChannelAware, ListQueryOptions, StoreListed } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import {
    CustomerBuyerTargetStrategy,
    CustomerGroupBuyerTargetStrategy,
} from '../../config/catalog/default-buyer-target-strategies';
import { ConfigService } from '../../config/config.service';
import { findTablesOwnedBy, findTablesWithStoreRecords } from '../../connection/owner-metadata';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { VendureEntity } from '../../entity/base/base.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { Listing, ListingStatus } from '../../entity/listing/listing.entity';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { Country } from '../../entity/region/country.entity';
import { RoleAssignment } from '../../entity/role-assignment/role-assignment.entity';
import { Role } from '../../entity/role/role.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Session } from '../../entity/session/session.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { StoreLink } from '../../entity/store-link/store-link.entity';
import { Store, StoreGlobalCatalog } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus';
import { ChangeChannelEvent } from '../../event-bus/events/change-channel-event';
import { ChannelEvent } from '../../event-bus/events/channel-event';
import { CountryEvent } from '../../event-bus/events/country-event';
import { CustomerPoolEvent } from '../../event-bus/events/customer-pool-event';
import { ListingEvent } from '../../event-bus/events/listing-event';
import { MarketEvent } from '../../event-bus/events/market-event';
import { MarketTaxSettings, MarketTaxSettingsEvent } from '../../event-bus/events/market-tax-settings-event';
import { OrderEvent } from '../../event-bus/events/order-event';
import { SalesChannelEvent } from '../../event-bus/events/sales-channel-event';
import { SellerEvent } from '../../event-bus/events/seller-event';
import { StoreAssignmentEvent } from '../../event-bus/events/store-assignment-event';
import { StoreEvent } from '../../event-bus/events/store-event';
import { StoreGlobalCatalogEvent } from '../../event-bus/events/store-global-catalog-event';
import {
    StoreStockSetting,
    StoreStockSettingsEvent,
} from '../../event-bus/events/store-stock-settings-event';
import { ChannelAssignmentService } from '../helpers/channel-assignment/channel-assignment.service';
import {
    CatalogLinkOwner,
    catalogLinkPropertiesOf,
    catalogLinksExist,
} from '../helpers/channel-enabled-checker/catalog-gates';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    relabelBasePriceLists,
    removeMarketsFromPriceLists,
    writeBaseLists,
} from '../helpers/store-mirror/base-price-lists';
import {
    excludePureSellerChannels,
    withoutPureSellerChannels,
} from '../helpers/store-mirror/seller-channel-record';
import {
    deleteStoreMirror,
    findStoreMirrorDrift,
    isWriteConflict,
    storeMirrorInputFields,
    writeStoreMirror,
} from '../helpers/store-mirror/store-mirror';
import { assertGlobalContext } from '../helpers/utils/assert-global-context';
import { isChannelAwareMetadata } from '../helpers/utils/is-channel-aware-metadata';
import {
    findMarketIdsWithOrders,
    findMarketsDeletionBlockers,
} from '../helpers/utils/market-deletion-guards';
import { changedMarketTaxSettings, marketTaxSettingsOf } from '../helpers/utils/market-tax-settings';
import { getStoreIdOfChannel, isVisibleInStore } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';
import { assertSalesChannelValuesFree } from '../helpers/utils/sales-channel-values';
import { getStoreScope } from '../helpers/utils/store-scope';

import { GlobalSettingsService } from './global-settings.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RoleService } from './role.service';

const TOKEN_CACHE_SIZE = 10_000;
const MISS_CACHE_SIZE = 1_000;
/** The PriceList target types of the core BuyerTargetStrategies whose ids are accounts of a CustomerPool. */
function poolBuyerTargetTypes(): string[] {
    return [new CustomerGroupBuyerTargetStrategy().type, new CustomerBuyerTargetStrategy().type];
}

type CacheEntry<T> = { value: Promise<T>; expires: number; resolved?: boolean };

/**
 * A SalesChannel found by its token, with the Channel of its Store.
 *
 * @internal
 */
export interface SalesChannelOfToken {
    channel: Channel;
    salesChannel: SalesChannel;
}

/**
 * @description
 * Contains methods relating to {@link Channel} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ChannelService {
    /**
     * Channels are looked up on every request, so lookups by token, the default Channel and the
     * Channel count are cached per process. Promises are cached so that concurrent misses share
     * one query. Once resolved, unknown tokens move to a smaller cache of their own, so that a
     * flood of them cannot evict the count or the default Channel, and can only evict known tokens
     * while their query is in flight.
     */
    private countCache = new Map<string, CacheEntry<number>>();
    private defaultChannelCache = new Map<string, CacheEntry<Channel | undefined>>();
    private tokenCache = new Map<string, CacheEntry<Channel | undefined>>();
    private missCache = new Map<string, CacheEntry<Channel | undefined>>();
    private storeMirrorCache = new Map<string, CacheEntry<RequestContextScope>>();
    private storeMarketsCache = new Map<string, CacheEntry<Market[]>>();
    private storeSalesChannelsCache = new Map<string, CacheEntry<SalesChannel[]>>();
    private salesChannelTokenCache = new Map<string, CacheEntry<SalesChannelOfToken | undefined>>();
    private salesChannelMissCache = new Map<string, CacheEntry<SalesChannelOfToken | undefined>>();
    private storeCountCache = new Map<string, CacheEntry<number>>();
    private onlyStoreCache = new Map<string, CacheEntry<ID | undefined>>();
    private storeChannelCache = new Map<string, CacheEntry<Channel | undefined>>();
    private storeChannelMissCache = new Map<string, CacheEntry<Channel | undefined>>();
    private sellerCache = new Map<string, CacheEntry<Seller | undefined>>();
    private sellerMissCache = new Map<string, CacheEntry<Seller | undefined>>();
    private catalogLinksCache = new Map<string, CacheEntry<boolean>>();
    private sellerStoreCache = new Map<string, CacheEntry<true | undefined>>();
    private sellerStoreMissCache = new Map<string, CacheEntry<true | undefined>>();
    /**
     * Transactions which have created, updated or deleted a Channel. They skip the cache entirely
     * until they end, because other requests may refill it from the committed data in the meantime.
     */
    private channelWriters = new WeakSet<EntityManager>();

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private globalSettingsService: GlobalSettingsService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private listQueryBuilder: ListQueryBuilder,
        private roleAssignmentService: RoleAssignmentService,
        private roleService: RoleService,
        private channelAssignmentService: ChannelAssignmentService,
    ) {
        // The caches are also cleared synchronously in create, update and delete, but that happens
        // before the transaction commits. Events are published after the commit, so clearing again
        // here drops anything another request cached from the old data in the meantime.
        // TODO(v4-channels P0-1): ChannelEvent is replaced by StoreEvent, MarketEvent, SalesChannelEvent and CustomerPoolEvent; clear the cache on each.
        this.eventBus.ofType(ChannelEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(StoreEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(MarketEvent).subscribe(() => this.clearCache());
        this.eventBus.ofType(SalesChannelEvent).subscribe(() => this.clearCache());
        // The cached Markets include their countries, and Markets and Sellers hold country codes
        this.eventBus.ofType(CountryEvent).subscribe(() => this.clearCache());
        // The cached Store mirrors include the Store's CustomerPool.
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
     * When the app is bootstrapped, ensure a default Channel exists.
     *
     * @internal
     */
    async initChannels() {
        await this.ensureDefaultChannelExists();
    }

    /**
     * @description
     * Assigns a ChannelAware entity to the default Channel as well as any channel
     * specified in the RequestContext. This method will not save the entity to the database, but
     * assigns the `channels` property of the entity.
     *
     * @deprecated Use `StoreAssignmentService.assignToStore()` for a {@link StoreAware} entity.
     * Channel is being replaced by Store, Market and SalesChannel.
     */
    async assignToCurrentChannel<T extends ChannelAware & VendureEntity>(
        entity: T,
        ctx: RequestContext,
    ): Promise<T> {
        const defaultChannel = await this.getDefaultChannel(ctx);
        const channelIds = unique([ctx.channelId, defaultChannel.id]);
        // TODO(v4-channels P1-2): an ALL Store lists a global Product or Collection without a row; kept for per-Store custom fields and enabledInChannel.
        entity.channels = channelIds.map(id => ({ id })) as any;
        // TODO(v4-channels P11-2): ChangeChannelEvent goes with Channel. The entity is unsaved, so no StoreAssignmentEvent.
        await this.eventBus.publish(new ChangeChannelEvent(ctx, entity, [ctx.channelId], 'assigned'));
        return entity;
    }

    /**
     * This method is used to bypass a bug with Typeorm when working with ManyToMany relationships.
     * For some reason, a regular query does not return all the channels that an entity has.
     * This is a most optimized way to get all the channels that an entity has.
     *
     * @param ctx - The RequestContext object.
     * @param entityType - The type of the entity.
     * @param entityId - The ID of the entity.
     * @returns A promise that resolves to an array of objects, each containing a channel ID.
     * @private
     */
    private async getAssignedEntityChannels<T extends StoreListed>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: T['id'],
    ): Promise<Array<{ channelId: ID }>> {
        if (this.channelAssignmentService.getMetadata(entityType)) {
            const scopeIds = await this.channelAssignmentService.getScopeIdsOfRows(ctx, entityType, entityId);
            return scopeIds.map(channelId => ({ channelId }));
        }
        const repository = this.connection.getRepository(ctx, entityType);

        const metadata = repository.metadata;
        const channelsRelation = metadata.findRelationWithPropertyPath('channels');

        if (!channelsRelation) {
            throw new InternalServerError(`Could not find the channels relation for entity ${metadata.name}`);
        }

        const junctionTableName = channelsRelation.junctionEntityMetadata?.tableName;
        const junctionColumnName = channelsRelation.junctionEntityMetadata?.columns[0].databaseName;
        const inverseJunctionColumnName =
            channelsRelation.junctionEntityMetadata?.inverseColumns[0].databaseName;

        if (!junctionTableName || !junctionColumnName || !inverseJunctionColumnName) {
            throw new InternalServerError(
                `Could not find necessary join table information for the channels relation of entity ${metadata.name}`,
            );
        }

        return await this.connection
            .getRepository(ctx, entityType)
            .manager.createQueryBuilder()
            .select(`channel.${inverseJunctionColumnName}`, 'channelId')
            .from(junctionTableName, 'channel')
            .where(`channel.${junctionColumnName} = :entityId`, { entityId })
            .execute();
    }

    /**
     * @description
     * Assigns the entity to the given Channels and saves all changes to the database.
     *
     * For a StoreAware entity, use `StoreAssignmentService.assignToStores()`.
     *
     * If the entity has a channel assignment entity with per-channel data (see
     * {@link ChannelAssignment}), each new assignment starts with a copy of the entity's data from an
     * existing assignment: in the active Channel if the entity is assigned to it, otherwise in the
     * default Channel, otherwise in any Channel. If `assignmentData` is given, it is then applied to
     * the entity's assignments in all the given Channels, new or existing. `assignmentData` may only
     * contain per-channel data properties, and is validated before anything is written.
     *
     * @since 4.0.0 - also takes a ProductVariant, which is assigned to a Store with a {@link Listing}.
     */
    async assignToChannels<T extends StoreListed>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        channelIds: ID[],
        assignmentData?: Record<string, unknown>,
    ): Promise<T> {
        const hasAssignmentData = !!assignmentData && Object.keys(assignmentData).length > 0;
        if (hasAssignmentData) {
            // Validated before any write, so invalid data never leaves a partial assignment
            this.channelAssignmentService.assertWritable(entityType, assignmentData);
        }
        const relations = [];
        // This is a work-around for https://github.com/vendurehq/vendure/issues/1391
        // A better API would be to allow the consumer of this method to supply an entity instance
        // so that this join could be done prior to invoking this method.
        // TODO: overload the assignToChannels method to allow it to take an entity instance
        if (entityType === (Order as any)) {
            relations.push('lines', 'shippingLines', 'surcharges');
        }
        const entity = await this.connection.getEntityOrThrow(ctx, entityType, entityId, {
            loadEagerRelations: false,
            relationLoadStrategy: 'query',
            where: {
                id: entityId,
            } as FindOptionsWhere<T>,
            relations,
        });
        const assignedChannels = await this.getAssignedEntityChannels(ctx, entityType, entityId);

        const newChannelIds = channelIds.filter(
            id => !assignedChannels.some(ec => idsAreEqual(ec.channelId, id)),
        );

        if (!newChannelIds.length) {
            if (hasAssignmentData) {
                await this.channelAssignmentService.update(
                    ctx,
                    entityType,
                    [entityId],
                    channelIds,
                    assignmentData,
                );
            }
            return entity;
        }

        await this.addAssignmentRows(ctx, entityType, entity.id, newChannelIds);
        // New assignments start with the per-channel data of an existing assignment: the active
        // Channel's if the entity is already assigned to it, otherwise the default Channel's,
        // otherwise any.
        const sourceChannelId = await this.getAssignmentSourceChannelId(
            ctx,
            assignedChannels.map(ec => ec.channelId),
        );
        if (sourceChannelId != null) {
            await this.channelAssignmentService.copyAssignment(
                ctx,
                entityType,
                entityId,
                sourceChannelId,
                newChannelIds,
            );
        }
        if (hasAssignmentData) {
            await this.channelAssignmentService.update(
                ctx,
                entityType,
                [entityId],
                channelIds,
                assignmentData,
            );
        }

        await this.publishAssignmentEvents(ctx, entity, entityType, newChannelIds, 'assigned');
        return entity;
    }

    private async addAssignmentRows(ctx: RequestContext, entityType: Type<any>, entityId: ID, ids: ID[]) {
        if (this.channelAssignmentService.getMetadata(entityType)) {
            await this.channelAssignmentService.insertRows(ctx, entityType, entityId, ids);
            return;
        }
        await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('channels')
            .of(entityId)
            .add(ids);
    }

    private async removeAssignmentRows(ctx: RequestContext, entityType: Type<any>, entityId: ID, ids: ID[]) {
        if (this.channelAssignmentService.getMetadata(entityType)) {
            await this.channelAssignmentService.deleteRows(ctx, entityType, entityId, ids);
            return;
        }
        await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('channels')
            .of(entityId)
            .remove(ids);
    }

    // TODO(v4-channels P11-2): the Channel ids are also the ids of their Stores while Channel exists.
    private async getStoresWithImplicitMembership(
        ctx: RequestContext,
        entityType: Type<any>,
        entityId: ID,
        channelIds: ID[],
    ): Promise<ID[]> {
        // Rows which hold only values say nothing about where the entity is read: removing one
        // deletes it, and the Store reads the default values again
        if (this.channelAssignmentService.getMetadata(entityType)?.valuesOnly) {
            return [];
        }
        const storeIds = await this.channelAssignmentService.getStoreIdsWithImplicitMembership(
            ctx,
            entityType,
            [entityId],
            channelIds,
        );
        return storeIds.get(String(entityId)) ?? [];
    }

    private async getAssignmentSourceChannelId(ctx: RequestContext, assignedChannelIds: ID[]) {
        if (!assignedChannelIds.length) {
            return;
        }
        // TODO(v4-channels P11-2): for Store-keyed rows the source is the active Store; its id equals ctx.channelId until then.
        if (assignedChannelIds.some(id => idsAreEqual(id, ctx.channelId))) {
            return ctx.channelId;
        }
        const defaultChannel = await this.getDefaultChannel(ctx);
        if (assignedChannelIds.some(id => idsAreEqual(id, defaultChannel.id))) {
            return defaultChannel.id;
        }
        return assignedChannelIds[0];
    }

    /**
     * @description
     * Removes the entity from the given Channels and saves.
     */
    async removeFromChannels<T extends StoreListed>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        channelIds: ID[],
    ): Promise<T | undefined> {
        const entity = await this.connection.getRepository(ctx, entityType).findOne({
            loadEagerRelations: false,
            relationLoadStrategy: 'query',
            where: {
                id: entityId,
            } as FindOptionsWhere<T>,
        });
        if (!entity) {
            return;
        }
        const assignedChannels = await this.getAssignedEntityChannels(ctx, entityType, entityId);
        // A Product, Collection or ProductVariant is still in a Store which lists it without a row,
        // such as a Store with `globalCatalog: ALL`, so removing it there writes a row which takes it
        // off sale (`enabled: false`, or a `PAUSED` Listing), instead of deleting its row. A Product's
        // row also says whether it is disabled in the Store (`enabledInChannel`), so there, removing
        // and disabling a Product write the same row.
        const implicitStoreIds = await this.getStoresWithImplicitMembership(
            ctx,
            entityType,
            entityId,
            channelIds,
        );
        if (implicitStoreIds.length) {
            const { property, offSale } =
                this.channelAssignmentService.getMetadataOrThrow(entityType).listedWhen;
            // Inserts the row first where there is none
            await this.channelAssignmentService.update(ctx, entityType, [entityId], implicitStoreIds, {
                [property]: offSale,
            });
        }

        const existingChannelIds = channelIds.filter(
            id =>
                assignedChannels.some(ec => idsAreEqual(ec.channelId, id)) &&
                !implicitStoreIds.some(storeId => idsAreEqual(storeId, id)),
        );

        if (!existingChannelIds.length) {
            return implicitStoreIds.length ? entity : undefined;
        }
        await this.removeAssignmentRows(ctx, entityType, entity.id, existingChannelIds);
        await this.publishAssignmentEvents(ctx, entity, entityType, existingChannelIds, 'removed');
        return entity;
    }

    /**
     * Publishes the ChangeChannelEvent and, for an entity whose `channels` relation is keyed by
     * Store (such as Product and Collection), the StoreAssignmentEvent. Each Store has the id of the
     * Channel it mirrors, so the Channel ids are also the Store ids.
     */
    private async publishAssignmentEvents<T extends StoreListed>(
        ctx: RequestContext,
        entity: T,
        entityType: Type<T>,
        channelIds: ID[],
        type: 'assigned' | 'removed',
    ) {
        // TODO(v4-channels P11-2): ChangeChannelEvent goes with Channel.
        await this.eventBus.publish(new ChangeChannelEvent(ctx, entity, channelIds, type, entityType));
        if (getStoreScope(this.connection.rawConnection.getMetadata(entityType)) === 'storeAssignment') {
            await this.eventBus.publish(new StoreAssignmentEvent(ctx, entity, entityType, channelIds, type));
        }
    }

    /**
     * @description
     * Given a channel token, returns the corresponding Channel if it exists, else will throw
     * a {@link ChannelNotFoundError}.
     */
    async getChannelFromToken(token: string): Promise<Channel>;
    async getChannelFromToken(ctx: RequestContext, token: string): Promise<Channel>;
    async getChannelFromToken(ctxOrToken: RequestContext | string, token?: string): Promise<Channel> {
        const [ctx, channelToken] =
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            ctxOrToken instanceof RequestContext ? [ctxOrToken, token!] : [undefined, ctxOrToken];

        const channelCount = await this.cached(ctx, this.countCache, 'count', repository =>
            repository.count(),
        );
        if (channelCount === 1 || channelToken === '') {
            // there is only the default channel, so return it
            return this.getDefaultChannel(ctx);
        }
        // Misses are cached too, so unknown tokens do not query the database on every request
        const channel = await this.cached(
            ctx,
            this.tokenCache,
            channelToken,
            // The database collation may be case-insensitive (e.g. MySQL), but tokens must match exactly
            repository =>
                this.findChannel(repository, { token: channelToken }).then(result =>
                    result?.token === channelToken ? result : undefined,
                ),
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.missCache },
        );
        if (!channel) {
            throw new ChannelNotFoundError(channelToken);
        }
        return channel;
    }

    /**
     * @description
     * Returns the default Channel.
     */
    async getDefaultChannel(ctx?: RequestContext): Promise<Channel> {
        const defaultChannel = await this.cached(ctx, this.defaultChannelCache, 'default', repository =>
            this.findChannel(repository, { code: DEFAULT_CHANNEL_CODE }),
        );

        if (!defaultChannel) {
            throw new InternalServerError('error.default-channel-not-found');
        }
        return defaultChannel;
    }

    /**
     * @description
     * Returns the Store, Market and SalesChannel which mirror the given Channel, with the Store's
     * pool, the Market's zones and the SalesChannel's allowed Markets. The Market and
     * SalesChannel are the Store's default ones. They are cached per
     * process like the Channels themselves, so a request for a cached Channel does not query the
     * database for its mirror either. A missing mirror row is left out of the result, and a result
     * with a missing row is not cached.
     *
     * Part of the v4 Channel redesign: while Channel still exists, this is how a
     * {@link RequestContext} gets its Store, Market and SalesChannel.
     *
     * @internal
     */
    async getStoreMirror(ctx: RequestContext | undefined, channelId: ID): Promise<RequestContextScope> {
        return this.cached(
            ctx,
            this.storeMirrorCache,
            String(channelId),
            async repository => {
                const { manager } = repository;
                // One after the other: the manager may hold a single connection
                const store = await manager
                    .getRepository(Store)
                    .findOne({ where: { id: channelId }, relations: { pool: true } });
                // The Channel's Market is its Store's default Market
                const market =
                    store?.defaultMarketId != null
                        ? await manager.getRepository(Market).findOne({
                              where: { id: store.defaultMarketId, storeId: store.id },
                              relations: { defaultTaxZone: true, defaultShippingZone: true },
                          })
                        : null;
                // The Channel's SalesChannel is its Store's default SalesChannel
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
                // An incomplete mirror is never cached: its rows may be written by a transaction
                // which has not committed yet, and a cached miss would hide them until the TTL
                // runs out.
                isCacheable: scope => !!(scope.store && scope.market && scope.salesChannel),
            },
        );
    }

    /**
     * @description
     * Returns the Markets of the Store, with their zones and countries, ordered by id. They are
     * read for every request which names a Market, so they are cached per process like the Store
     * mirrors, and the cache is cleared whenever a Market or Channel is written through its
     * service.
     *
     * Part of the v4 Channel redesign.
     *
     * @internal
     */
    async getStoreMarkets(ctx: RequestContext | undefined, storeId: ID): Promise<Market[]> {
        return this.cached(
            ctx,
            this.storeMarketsCache,
            String(storeId),
            repository =>
                repository.manager.getRepository(Market).find({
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
            repository => catalogLinksExist(repository.manager, owner, ownerId, properties),
            { maxSize: TOKEN_CACHE_SIZE },
        );
    }

    /**
     * @description
     * Returns whether the Seller sells in the Store: whether it has an `APPROVED` Listing there.
     * A Seller's Admin API request is checked against it, so it is cached per process. The cache is
     * cleared when a Listing's status changes through the `ListingService`, and when a Seller,
     * Store or Channel is written. Another instance clears it only after `channelCacheTtl`, so a
     * Listing paused there keeps the Seller's access to the Store for up to that long.
     *
     * @internal
     */
    async sellerSellsInStore(ctx: RequestContext | undefined, sellerId: ID, storeId: ID): Promise<boolean> {
        const sells = await this.cached(
            ctx,
            this.sellerStoreCache,
            `${String(sellerId)}:${String(storeId)}`,
            // A miss is undefined rather than false, so that it goes to the bounded miss cache
            async repository =>
                (await repository.manager.getRepository(Listing).exists({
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
     * Part of the v4 Channel redesign.
     *
     * @internal
     */
    async getStoreSalesChannels(ctx: RequestContext | undefined, storeId: ID): Promise<SalesChannel[]> {
        return this.cached(
            ctx,
            this.storeSalesChannelsCache,
            String(storeId),
            repository =>
                repository.manager.getRepository(SalesChannel).find({
                    where: { storeId },
                    relations: { allowedMarkets: true },
                    order: { id: 'ASC' },
                }),
            { maxSize: TOKEN_CACHE_SIZE, isCacheable: salesChannels => 0 < salesChannels.length },
        );
    }

    /**
     * @description
     * Returns the SalesChannel which has the given token, with its allowed Markets, and the Channel
     * whose Store it belongs to. Returns undefined if no SalesChannel has the token. Like Channels,
     * the results and the misses are cached per process.
     *
     * Part of the v4 Channel redesign: while Channel still exists, this is how a request's token
     * gives its SalesChannel, and through the SalesChannel's Store, its Channel.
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
            async repository => {
                const salesChannel = await repository.manager
                    .getRepository(SalesChannel)
                    .findOne({ where: { token }, relations: { allowedMarkets: true } });
                // The database collation may be case-insensitive (e.g. MySQL), but tokens must match exactly
                if (salesChannel?.token !== token) {
                    return undefined;
                }
                // The Store has the id of its Channel
                const channel = await this.findChannel(repository, { id: salesChannel.storeId });
                return channel && { channel, salesChannel };
            },
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.salesChannelMissCache },
        );
    }

    /**
     * @description
     * Returns the number of Stores. It is read for every context which names no Store (the
     * single-Store rule, see {@link RequestContextService}), so it is cached per process like the
     * Channel count. The cache is cleared whenever a Store is created or deleted, which while
     * Channel still exists happens only when a Channel is created or deleted, and after the startup
     * check, which runs after the migrations and may repair the mirror. Another process (a worker,
     * or another server instance) sees a new count when its own cache expires, after
     * `entityOptions.channelCacheTtl`.
     *
     * Part of the v4 Channel redesign.
     *
     * @internal
     */
    async getStoreCount(ctx?: RequestContext): Promise<number> {
        return this.cached(ctx, this.storeCountCache, 'count', repository =>
            repository.manager.getRepository(Store).count(),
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
        return this.cached(ctx, this.onlyStoreCache, 'only', async repository => {
            const stores = await repository.manager
                .getRepository(Store)
                .find({ select: { id: true }, order: { id: 'ASC' }, take: 2 });
            return stores.length === 1 ? stores[0].id : undefined;
        });
    }

    /**
     * @description
     * Returns the Channel which the Store with the given id mirrors, or undefined if there is
     * none. It is read for every Admin API request which names its Store in the Store header, so
     * it is cached per process like the Channels of tokens, misses included.
     *
     * Part of the v4 Channel redesign: while Channel still exists, a Store has the id of its
     * Channel, and a context is in the Channel of its Store.
     *
     * @internal
     */
    async getChannelOfStore(ctx: RequestContext | undefined, storeId: ID): Promise<Channel | undefined> {
        // TODO(v4-channels P11-2): a context names its Store without a Channel once Channel goes.
        return this.cached(
            ctx,
            this.storeChannelCache,
            String(storeId),
            // A pure Seller's Channel has no Store
            async repository => {
                const channel = await this.findChannel(repository, { id: storeId });
                return channel && (await withoutPureSellerChannels(repository.manager, [channel]))[0];
            },
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.storeChannelMissCache },
        );
    }

    /**
     * @description
     * Returns the Seller with the given id, or undefined if there is none. It is read for every
     * Admin API request in a Seller context, so it is cached per process like the Store mirrors,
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
            repository =>
                repository.manager
                    .getRepository(Seller)
                    .findOne({ where: { id: sellerId } })
                    .then(result => result ?? undefined),
            { maxSize: TOKEN_CACHE_SIZE, missCache: this.sellerMissCache },
        );
        // A copy, so that a change to the Seller of one context does not reach the cache
        return seller && new Seller({ ...seller, customFields: { ...seller.customFields } });
    }

    /**
     * Clears the cached Channels, Store mirrors, Markets and Store count, after Stores or Markets
     * were written outside this service, as the startup check does when it repairs the mirror. With
     * the context of the write, its transaction skips the caches until it ends.
     *
     * Part of the v4 Channel redesign.
     *
     * @internal
     */
    clearStoreCaches(ctx?: RequestContext) {
        this.clearCache(ctx);
    }

    /**
     * @description
     * Brings the Store's Channel and base PriceLists in line with its Markets, after a Market was
     * created, changed or deleted: the Channel's `availableCurrencyCodes` become the currencies of
     * the Store's Markets, and the Store has a base list for each, with the Markets'
     * `pricesIncludeTax`.
     *
     * @internal
     */
    async syncStoreWithMarkets(ctx: RequestContext, storeId: ID): Promise<void> {
        const manager = this.connection.getRepository(ctx, Channel).manager;
        const channel = await manager.getRepository(Channel).findOne({
            where: { id: storeId },
            select: { id: true, defaultCurrencyCode: true, availableCurrencyCodes: true },
        });
        if (channel) {
            const markets = await manager
                .getRepository(Market)
                .find({ where: { storeId }, select: { id: true, currencyCode: true }, order: { id: 'ASC' } });
            const currencies = unique([channel.defaultCurrencyCode, ...markets.map(m => m.currencyCode)]);
            if (currencies.join() !== (channel.availableCurrencyCodes ?? []).join()) {
                await manager
                    .getRepository(Channel)
                    .update(channel.id, { availableCurrencyCodes: currencies });
            }
        }
        await writeBaseLists(manager, [storeId]);
        this.clearCache(ctx);
    }

    /**
     * The Markets of the Store in currencies which the Channel no longer has are deleted, as the
     * Store's currencies are its Markets'. A Market which a SalesChannel defaults to or allows,
     * which restricts a PaymentMethod, or which has Orders, is refused.
     */
    private async deleteMarketsOfRemovedCurrencies(
        ctx: RequestContext,
        channel: Channel,
        removed: CurrencyCode[],
    ): Promise<Market[]> {
        if (!removed.length) {
            return [];
        }
        const store = await this.connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: channel.id }, select: { id: true, defaultMarketId: true } });
        const markets = (
            await this.connection
                .getRepository(ctx, Market)
                .find({ where: { storeId: channel.id, currencyCode: In(removed) } })
        ).filter(m => !idsAreEqual(m.id, store?.defaultMarketId));
        if (!markets.length) {
            return [];
        }
        const blockersByMarketId = await findMarketsDeletionBlockers(
            this.connection,
            ctx,
            markets.map(m => m.id),
        );
        for (const market of markets) {
            const blockers = blockersByMarketId.get(String(market.id));
            if (!blockers) {
                continue;
            }
            if (blockers.salesChannels.length) {
                throw new UserInputError('error.market-currency-used-by-sales-channels', {
                    currencyCode: market.currencyCode,
                    code: market.code,
                    salesChannelCodes: blockers.salesChannels.map(sc => sc.code).join(', '),
                });
            }
            if (blockers.paymentMethods.length) {
                throw new UserInputError('error.market-currency-used-by-payment-methods', {
                    currencyCode: market.currencyCode,
                    code: market.code,
                    paymentMethodCodes: blockers.paymentMethods.map(pm => pm.code).join(', '),
                });
            }
            if (blockers.hasOrders) {
                throw new UserInputError('error.market-currency-in-use', {
                    currencyCode: market.currencyCode,
                    code: market.code,
                });
            }
        }
        const manager = this.connection.getRepository(ctx, Market).manager;
        await removeMarketsFromPriceLists(manager, { deleted: markets.map(m => m.id) });
        await manager.getRepository(Market).delete({ id: In(markets.map(m => m.id)) });
        return markets;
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

    private findMarketCurrencies(ctx: RequestContext, storeId: ID): Promise<Market[]> {
        return this.connection.getRepository(ctx, Market).find({
            where: { storeId },
            select: { id: true, storeId: true, code: true, currencyCode: true },
            order: { id: 'ASC' },
        });
    }

    /**
     * The Store mirror creates a Market for each new currency of the Channel, and a change of the
     * default currency moves the default Market to it. Both change which prices the Store's Markets
     * show, so a MarketEvent is published for each, as MarketService does.
     */
    private async publishMirroredMarketChanges(ctx: RequestContext, before: Market[], after: Market[]) {
        for (const market of after) {
            const previous = before.find(m => idsAreEqual(m.id, market.id));
            if (!previous) {
                await this.eventBus.publish(new MarketEvent(ctx, market, 'created'));
            } else if (previous.currencyCode !== market.currencyCode) {
                await this.eventBus.publish(
                    new MarketEvent(ctx, market, 'updated', {
                        id: market.id,
                        currencyCode: market.currencyCode,
                    }),
                );
            }
        }
    }

    /**
     * The default Market of the Store, if it has Orders. The default currency of a Channel is the
     * currency of this Market, so when it changes, the Orders move to the Market of their currency.
     */
    private async findDefaultMarketWithOrders(ctx: RequestContext, storeId: ID): Promise<Market | undefined> {
        const store = await this.connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: storeId }, select: { id: true, defaultMarketId: true } });
        const market =
            store?.defaultMarketId != null
                ? await this.connection
                      .getRepository(ctx, Market)
                      .findOne({ where: { id: store.defaultMarketId } })
                : null;
        return market ? (await this.marketsWithOrders(ctx, [market]))[0] : undefined;
    }

    /**
     * Moves the Orders of the Store's default Market which are in the given currency, its currency
     * before a change of the Channel's default currency, to the Store's Market in that currency,
     * which the Store mirror created with the same settings. They keep their currency and prices.
     */
    private async moveOrdersToCurrencyMarket(
        ctx: RequestContext,
        defaultMarket: Market,
        currencyCode: CurrencyCode,
    ): Promise<void> {
        const target = await this.connection.getRepository(ctx, Market).findOne({
            where: { storeId: defaultMarket.storeId, currencyCode, id: Not(defaultMarket.id) },
            order: { id: 'ASC' },
        });
        if (!target) {
            throw new InternalServerError('error.currency-not-available', { currencyCode });
        }
        await this.connection
            .getRepository(ctx, Order)
            .update({ marketId: defaultMarket.id, currencyCode }, { marketId: target.id });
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

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Channel>,
        relations?: RelationPaths<Channel>,
    ): Promise<PaginatedList<Channel>> {
        const qb = this.listQueryBuilder.build(Channel, options, {
            relations: relations ?? ['defaultShippingZone', 'defaultTaxZone'],
            ctx,
        });
        // A pure Seller's Channel has no Store
        return excludePureSellerChannels(qb, this.connection.getRepository(ctx, Channel).manager)
            .then(q => q.getManyAndCount())
            .then(([items, totalItems]) => ({
                items,
                totalItems,
            }));
    }

    /**
     * @description
     * Lists the Channels the active user may see, which is every Channel for a user who holds one
     * of the `permissions` globally, and otherwise the Channels whose Store they hold one on, and
     * those of the Sellers they hold one for. Without `permissions`, a user sees the Channels they
     * hold any permission on, as a channel switcher lists them. The totals and the pagination count
     * only the visible rows. A context with no active user is not restricted.
     *
     * @since 4.0.0
     */
    async findAllVisible(
        ctx: RequestContext,
        options?: ListQueryOptions<Channel>,
        permissions?: Permission[],
    ): Promise<PaginatedList<Channel>> {
        const qb = this.listQueryBuilder.build(Channel, options, {
            relations: ['defaultShippingZone', 'defaultTaxZone'],
            ctx,
        });
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, permissions);
        if (visible && !visible.all) {
            // A Store has the id of its Channel
            qb.andWhere(
                new Brackets(visibleQb => {
                    visibleQb.where('1 = 0');
                    if (!permissions) {
                        // Any permission: the scopes of the user's own assignments
                        const assigned = (column: 'storeId' | 'sellerId') =>
                            qb
                                .subQuery()
                                .select(`visibleAssignment.${column}`)
                                .from(RoleAssignment, 'visibleAssignment')
                                .where('visibleAssignment.userId = :visibleUserId')
                                .andWhere(`visibleAssignment.${column} IS NOT NULL`)
                                .getQuery();
                        visibleQb
                            .orWhere(`${qb.alias}.id IN ${assigned('storeId')}`)
                            .orWhere(`${qb.alias}.sellerId IN ${assigned('sellerId')}`);
                        qb.setParameter('visibleUserId', ctx.activeUserId);
                        return;
                    }
                    if (visible.storeIds.length) {
                        visibleQb.orWhere(`${qb.alias}.id IN (:...visibleStoreIds)`, {
                            visibleStoreIds: visible.storeIds,
                        });
                    }
                    if (visible.sellerIds.length) {
                        visibleQb.orWhere(`${qb.alias}.sellerId IN (:...visibleSellerIds)`, {
                            visibleSellerIds: visible.sellerIds,
                        });
                    }
                }),
            );
        }
        const [items, totalItems] = await (
            await excludePureSellerChannels(qb, this.connection.getRepository(ctx, Channel).manager)
        ).getManyAndCount();
        return { items, totalItems };
    }

    findOne(ctx: RequestContext, id: ID): Promise<Channel | undefined> {
        return this.connection
            .getRepository(ctx, Channel)
            .findOne({ where: { id }, relations: { defaultShippingZone: true, defaultTaxZone: true } })
            .then(result => result ?? undefined);
    }

    /**
     * The Channel with the given id, unless the v3 data migration made it a pure Seller, which has
     * no Store to write.
     */
    private async findOneWithStore(ctx: RequestContext, id: ID): Promise<Channel | undefined> {
        const channel = await this.findOne(ctx, id);
        if (!channel) {
            return undefined;
        }
        const manager = this.connection.getRepository(ctx, Channel).manager;
        return (await withoutPureSellerChannels(manager, [channel]))[0];
    }

    /**
     * @description
     * Returns the Channel with the given id if it is visible to the active user under the same
     * scope rules as {@link findAllVisible}. Returns `undefined` otherwise so Channels outside the
     * active user's scope (and their tokens) are not disclosed.
     *
     * @since 4.0.0
     */
    async findOneVisible(
        ctx: RequestContext,
        id: ID,
        permissions?: Permission[],
    ): Promise<Channel | undefined> {
        // Match findAllVisible(): pure-seller Channels have no Store and are hidden from Channel queries
        const channel = await this.findOneWithStore(ctx, id);
        if (!channel) {
            return undefined;
        }
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, permissions);
        if (!visible || visible.all) {
            return channel;
        }
        if (visible.storeIds.some(storeId => idsAreEqual(storeId, channel.id))) {
            return channel;
        }
        if (
            channel.sellerId != null &&
            visible.sellerIds.some(sellerId => idsAreEqual(sellerId, channel.sellerId))
        ) {
            return channel;
        }
        return undefined;
    }

    /**
     * @description
     * Creates a new Channel from the given input, validating the default language code and
     * resolving the default tax and shipping Zones and the Seller if provided.
     *
     * Since v3.8.0, the new Channel is automatically assigned to the SuperAdmin and Customer
     * roles. Without these assignments a Channel is not administrable (it does not appear in the
     * Dashboard) and cannot support customer accounts, so callers no longer need to assign these
     * roles themselves.
     */
    async create(
        ctx: RequestContext,
        input: CreateChannelInput,
    ): Promise<ErrorResultUnion<CreateChannelResult, Channel>> {
        this.assertStockSettingsNotNull(input);
        const customerPool = await this.getInputCustomerPool(ctx, input.customerPoolId);
        const taxCountryCode = await this.validTaxCountryCode(ctx, input.taxCountryCode);
        const { defaultCurrencyCode, globalCatalog, ...channelInput } = input;
        const channel = new Channel({
            ...channelInput,
            taxCountryCode: taxCountryCode ?? null,
            defaultCurrencyCode,
            availableCurrencyCodes: input.availableCurrencyCodes ?? [defaultCurrencyCode],
            availableLanguageCodes: input.availableLanguageCodes ?? [input.defaultLanguageCode],
        });
        const defaultLanguageValidationResult = await this.validateDefaultLanguageCode(ctx, input);
        if (isGraphQlErrorResult(defaultLanguageValidationResult)) {
            return defaultLanguageValidationResult;
        }
        await this.assertMirrorValuesFreeForSalesChannel(ctx, undefined, { token: input.token });
        if (input.defaultTaxZoneId) {
            channel.defaultTaxZone = await this.getDefaultZoneOrThrow(ctx, input.defaultTaxZoneId);
        }
        if (input.defaultShippingZoneId) {
            channel.defaultShippingZone = await this.getDefaultZoneOrThrow(ctx, input.defaultShippingZoneId);
        }
        const newChannel = await this.connection.getRepository(ctx, Channel).save(channel);
        if (input.sellerId) {
            const seller = await this.connection.getEntityOrThrow(ctx, Seller, input.sellerId);
            newChannel.seller = seller;
            await this.connection.getRepository(ctx, Channel).save(newChannel);
        }
        await this.customFieldRelationService.updateRelations(ctx, Channel, input, newChannel);
        await writeStoreMirror(this.connection.getRepository(ctx, Channel).manager, [newChannel.id]);
        if (customerPool) {
            await this.setStorePool(ctx, newChannel.id, customerPool.id);
        }
        if (globalCatalog) {
            // TODO(v4-channels P11-2): the Store has the Channel's id, and globalCatalog moves to the Store's own input.
            await this.connection.getRepository(ctx, Store).update(newChannel.id, {
                globalCatalog: StoreGlobalCatalog[globalCatalog],
            });
        }
        // No assignment rows are written for the new Channel's Store: global assignments, such as
        // SuperAdmin, cover it at check time (see RoleAssignment).
        this.clearCache(ctx);
        // TODO(v4-channels P0-1): ChannelEvent is replaced by StoreEvent, MarketEvent, SalesChannelEvent and CustomerPoolEvent.
        await this.eventBus.publish(new ChannelEvent(ctx, newChannel, 'created', input));
        return newChannel;
    }

    /**
     * @description
     * Updates a Channel. Throws a ForbiddenError if the active user does not hold the
     * `UpdateChannel` or `UpdateStore` permission on the target Channel. A SuperAdmin is exempt. A
     * RequestContext with no session skips the check.
     */
    async update(
        ctx: RequestContext,
        input: UpdateChannelInput,
    ): Promise<ErrorResultUnion<UpdateChannelResult, Channel>> {
        return this.performUpdate(ctx, input, [Permission.UpdateChannel, Permission.UpdateStore]);
    }

    /**
     * Updates the mirrored fields of a Store's default Market through its Channel, accepting
     * `UpdateMarket` and `UpdateSettings` in addition to `UpdateChannel` and `UpdateStore`.
     *
     * @internal
     */
    async updateFromDefaultMarket(
        ctx: RequestContext,
        input: UpdateChannelInput,
    ): Promise<ErrorResultUnion<UpdateChannelResult, Channel>> {
        return this.performUpdate(ctx, input, [
            Permission.UpdateChannel,
            Permission.UpdateStore,
            Permission.UpdateMarket,
            Permission.UpdateSettings,
        ]);
    }

    private async performUpdate(
        ctx: RequestContext,
        input: UpdateChannelInput,
        requiredPermissions: Permission[],
    ): Promise<ErrorResultUnion<UpdateChannelResult, Channel>> {
        this.assertHasPermissionOnChannel(ctx, input.id, requiredPermissions);
        this.assertStockSettingsNotNull(input);
        const channel = await this.findOneWithStore(ctx, input.id);
        if (!channel) {
            throw new EntityNotFoundError('Channel', input.id);
        }
        const customerPool = await this.getInputCustomerPool(ctx, input.customerPoolId);
        if (customerPool) {
            await this.assertCustomerPoolCanChange(ctx, channel.id, customerPool.id);
        }
        const originalDefaultCurrencyCode = channel.defaultCurrencyCode;
        const originalCurrencyCodes = [...(channel.availableCurrencyCodes ?? [])];
        const originalCode = channel.code;
        const originalTrackInventory = channel.trackInventory;
        const originalOutOfStockThreshold = channel.outOfStockThreshold;
        const originalMarket = (await this.getStoreMirror(ctx, channel.id)).market;
        const originalTaxSettings = originalMarket && marketTaxSettingsOf(originalMarket);
        const taxCountryCode = await this.validTaxCountryCode(ctx, input.taxCountryCode);
        const defaultLanguageValidationResult = await this.validateDefaultLanguageCode(ctx, input);
        if (isGraphQlErrorResult(defaultLanguageValidationResult)) {
            return defaultLanguageValidationResult;
        }
        const updatedChannel = patchEntity(channel, input);
        if (taxCountryCode !== undefined) {
            updatedChannel.taxCountryCode = taxCountryCode;
        }
        if (input.defaultTaxZoneId) {
            updatedChannel.defaultTaxZone = await this.getDefaultZoneOrThrow(
                ctx,
                input.defaultTaxZoneId,
                updatedChannel.id,
            );
        }
        if (input.defaultShippingZoneId) {
            updatedChannel.defaultShippingZone = await this.getDefaultZoneOrThrow(
                ctx,
                input.defaultShippingZoneId,
                updatedChannel.id,
            );
        }
        if (input.sellerId) {
            const seller = await this.connection.getEntityOrThrow(ctx, Seller, input.sellerId);
            updatedChannel.seller = seller;
        }
        if (input.code && input.code !== originalCode) {
            await this.assertCodeFreeForMarket(ctx, channel.id, input.code);
            await this.assertMirrorValuesFreeForSalesChannel(ctx, channel.id, { code: input.code });
        }
        if (input.token && input.token !== channel.token) {
            await this.assertMirrorValuesFreeForSalesChannel(ctx, channel.id, { token: input.token });
        }
        let defaultMarketWithOrders: Market | undefined;
        if (input.defaultCurrencyCode) {
            const newCurrencyCode = input.defaultCurrencyCode;
            updatedChannel.availableCurrencyCodes = unique([
                ...updatedChannel.availableCurrencyCodes,
                updatedChannel.defaultCurrencyCode,
            ]);
            if (originalDefaultCurrencyCode !== newCurrencyCode) {
                defaultMarketWithOrders = await this.findDefaultMarketWithOrders(ctx, channel.id);
            }
        }
        if (
            input.availableCurrencyCodes &&
            !updatedChannel.availableCurrencyCodes.includes(updatedChannel.defaultCurrencyCode)
        ) {
            throw new UserInputError(`error.available-currency-codes-must-include-default`, {
                defaultCurrencyCode: updatedChannel.defaultCurrencyCode,
            });
        }
        if (
            defaultMarketWithOrders &&
            !updatedChannel.availableCurrencyCodes.includes(originalDefaultCurrencyCode)
        ) {
            // Its Orders move to the Market of their currency, which the Channel must keep
            throw new UserInputError('error.market-currency-in-use', {
                currencyCode: originalDefaultCurrencyCode,
                code: defaultMarketWithOrders.code,
            });
        }
        const deletedMarkets = await this.deleteMarketsOfRemovedCurrencies(
            ctx,
            channel,
            originalCurrencyCodes.filter(c => !updatedChannel.availableCurrencyCodes.includes(c)),
        );
        if (
            input.defaultCurrencyCode &&
            originalDefaultCurrencyCode !== input.defaultCurrencyCode &&
            !updatedChannel.availableCurrencyCodes.includes(originalDefaultCurrencyCode)
        ) {
            // The default currency is the currency of the Store's default Market, whose prices
            // move with it when the old currency is removed, before the Store mirror below adds a
            // base list for the new currency.
            await relabelBasePriceLists(this.connection.getRepository(ctx, Channel).manager, {
                storeId: channel.id,
                oldCurrencyCode: originalDefaultCurrencyCode,
                newCurrencyCode: input.defaultCurrencyCode,
            });
        }
        await this.connection.getRepository(ctx, Channel).save(updatedChannel, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Channel, input, updatedChannel);
        // The Channel's currencies also decide its Store's base PriceLists. A pool change also
        // writes the mirror, so that a missing Store row exists before it is set.
        let mirroredMarkets: { before: Market[]; after: Market[] } | undefined;
        if (
            customerPool ||
            storeMirrorInputFields.some(field => input[field] !== undefined) ||
            input.availableCurrencyCodes !== undefined
        ) {
            const before = await this.findMarketCurrencies(ctx, updatedChannel.id);
            await writeStoreMirror(this.connection.getRepository(ctx, Channel).manager, [updatedChannel.id]);
            mirroredMarkets = { before, after: await this.findMarketCurrencies(ctx, updatedChannel.id) };
        }
        if (defaultMarketWithOrders) {
            await this.moveOrdersToCurrencyMarket(ctx, defaultMarketWithOrders, originalDefaultCurrencyCode);
        }
        if (customerPool) {
            await this.setStorePool(ctx, updatedChannel.id, customerPool.id);
        }
        let globalCatalogChange: { store: Store; previous: StoreGlobalCatalog } | undefined;
        if (input.globalCatalog) {
            // TODO(v4-channels P11-2): the Store has the Channel's id, and globalCatalog moves to the Store's own input.
            const storeRepository = this.connection.getRepository(ctx, Store);
            const store = await storeRepository.findOne({ where: { id: updatedChannel.id } });
            const globalCatalog = StoreGlobalCatalog[input.globalCatalog];
            if (store && store.globalCatalog !== globalCatalog) {
                await storeRepository.update(store.id, { globalCatalog });
                globalCatalogChange = { store, previous: store.globalCatalog };
                store.globalCatalog = globalCatalog;
            }
        }
        this.clearCache(ctx);
        for (const market of deletedMarkets) {
            await this.eventBus.publish(new MarketEvent(ctx, market, 'deleted', market.id));
        }
        if (mirroredMarkets) {
            await this.publishMirroredMarketChanges(ctx, mirroredMarkets.before, mirroredMarkets.after);
        }
        if (globalCatalogChange) {
            await this.eventBus.publish(
                new StoreGlobalCatalogEvent(ctx, globalCatalogChange.store, globalCatalogChange.previous),
            );
        }
        // TODO(v4-channels P0-1): ChannelEvent is replaced by StoreEvent, MarketEvent, SalesChannelEvent and CustomerPoolEvent.
        await this.eventBus.publish(new ChannelEvent(ctx, channel, 'updated', input));
        const changedStockSettings: StoreStockSetting[] = [];
        if (updatedChannel.trackInventory !== originalTrackInventory) {
            changedStockSettings.push('trackInventory');
        }
        if (updatedChannel.outOfStockThreshold !== originalOutOfStockThreshold) {
            changedStockSettings.push('outOfStockThreshold');
        }
        if (changedStockSettings.length) {
            const store = await this.connection.getEntityOrThrow(ctx, Store, updatedChannel.id);
            await this.eventBus.publish(new StoreStockSettingsEvent(ctx, store, changedStockSettings));
        }
        await this.publishDefaultMarketTaxSettings(ctx, channel.id, originalTaxSettings);
        return assertFound(this.findOne(ctx, channel.id));
    }

    /**
     * Publishes a MarketTaxSettingsEvent for the Store's default Market, whose settings are the
     * Channel's, if the update changed its tax settings.
     */
    private async publishDefaultMarketTaxSettings(
        ctx: RequestContext,
        storeId: ID,
        before: MarketTaxSettings | undefined,
    ) {
        const market = before && (await this.getStoreMirror(ctx, storeId)).market;
        if (!before || !market) {
            return;
        }
        const changed = changedMarketTaxSettings(before, marketTaxSettingsOf(market));
        if (changed.length) {
            await this.eventBus.publish(new MarketTaxSettingsEvent(ctx, market, changed, before));
        }
    }

    /**
     * The Channel's code is the code of its Store's default Market, so it can't be the code of a
     * further Market of the Store.
     */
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

    /**
     * The Channel's code and token are those of its Store's default SalesChannel, so they can't be
     * the code of a further SalesChannel of the Store, or the token of any further SalesChannel.
     */
    private async assertMirrorValuesFreeForSalesChannel(
        ctx: RequestContext,
        storeId: ID | undefined,
        values: { code?: string; token?: string },
    ) {
        await assertSalesChannelValuesFree(
            this.connection,
            ctx,
            { storeId, ...values },
            { exceptStoreDefaults: true },
        );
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
     * The stock settings are nullable in the GraphQL inputs, so that they can be omitted, but not
     * in the database: `patchEntity()` would write a `null` and the save would fail on the NOT
     * NULL constraint.
     */
    private assertStockSettingsNotNull(input: CreateChannelInput | UpdateChannelInput) {
        for (const field of ['trackInventory', 'outOfStockThreshold'] as const) {
            if (input[field] === null) {
                throw new UserInputError('error.channel-stock-setting-cannot-be-null', { field });
            }
        }
    }

    /**
     * @description
     * Deletes a Channel. Throws a ForbiddenError if the active user does not hold the
     * `DeleteChannel` or `DeleteStore` permission on the target Channel. A SuperAdmin is exempt. A RequestContext
     * with no session skips the check.
     *
     * The RoleAssignments in the Channel's Store are removed through
     * {@link RoleAssignmentService.removeAllAssignmentsOnScope} before the Store row goes,
     * so that a {@link RoleAssignmentEvent} is published and the affected Users' cached
     * sessions are evicted. The Roles the Store owns are deleted with it, each with a
     * {@link RoleEvent}.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        this.assertHasPermissionOnChannel(ctx, id, [Permission.DeleteChannel, Permission.DeleteStore]);
        const channel = await this.connection.getEntityOrThrow(ctx, Channel, id);
        if (channel.code === DEFAULT_CHANNEL_CODE)
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-default-channel'),
            };

        // The Channel's Store has the Channel's id. The owner foreign keys use NO ACTION, so a Store
        // which still owns entities cannot be deleted. Its PriceLists are deleted with it, as the
        // Channel's prices were, and so are its Roles, below. The repository is only used for its
        // manager, the transaction's EntityManager.
        const ownedTables = await findTablesOwnedBy(
            this.connection.getRepository(ctx, Channel).manager,
            { kind: 'store', storeId: id },
            [PriceList, Promotion, ShippingMethod, Role],
        );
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
                    ownerType: 'Channel',
                    tables: ownedTables.join(', '),
                }),
            };
        }
        // Store records (see StoreRecordColumns) reference the Store with RESTRICT
        const recordTables = await findTablesWithStoreRecords(
            this.connection.getRepository(ctx, Channel).manager,
            id,
        );
        if (recordTables.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-store-with-records', {
                    ownerType: 'Channel',
                    tables: recordTables.join(', '),
                }),
            };
        }

        // An Order belongs to its Store and Market. Placed Orders keep the Store, and carts and
        // draft Orders, which can no longer be completed, are deleted with it.
        const hasPlacedOrders = await this.ordersOfStore(ctx, id)
            .andWhere('order.orderPlacedAt IS NOT NULL')
            .getExists();
        if (hasPlacedOrders) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-store-with-records', {
                    ownerType: 'Channel',
                    tables: 'order',
                }),
            };
        }

        // Soft-deleted rows can't be edited or reassigned, and are never global, so the default
        // Store takes them over. This is after every check which can refuse the deletion.
        const defaultStoreId = getStoreIdOfChannel((await this.getDefaultChannel(ctx)).id);
        for (const entity of [Promotion, ShippingMethod]) {
            await this.connection
                .getRepository(ctx, entity)
                .update({ ownerStoreId: id, deletedAt: Not(IsNull()) }, { ownerStoreId: defaultStoreId });
        }

        const deletedChannel = new Channel(channel);
        const orders = await this.deleteUnplacedOrders(ctx, id);
        const sessions = this.connection.getRepository(ctx, Session);
        await sessions.delete({ activeStoreId: id });
        // TODO(v4-channels P11-2): goes with Session.activeChannel.
        await sessions.delete({ activeChannelId: id });
        await this.roleAssignmentService.removeAllAssignmentsOnScope(ctx, { storeId: id });
        await this.roleService.deleteRolesOwnedByStore(ctx, id);
        await deleteStoreMirror(this.connection.getRepository(ctx, Channel).manager, id);
        await this.connection.getRepository(ctx, Channel).delete(id);
        this.clearCache(ctx);
        for (const order of orders) {
            await this.eventBus.publish(new OrderEvent(ctx, order, 'deleted'));
        }
        // TODO(v4-channels P0-1): ChannelEvent is replaced by StoreEvent, MarketEvent, SalesChannelEvent and CustomerPoolEvent.
        await this.eventBus.publish(new ChannelEvent(ctx, deletedChannel, 'deleted', id));

        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * A Channel may only be modified by a user who holds the required permission on that particular
     * Channel, see GHSA-22x4-937q-5fr5.
     *
     * A SuperAdmin is exempt. The SuperAdmin permission is global (see {@link RoleAssignment}), so
     * the check on the active Channel answers for every Channel.
     *
     * A RequestContext with no session is skipped, because it belongs to an internal server-side
     * call such as Populator.setChannelDefaults(), which calls update() with RequestContext.empty().
     * With the default AuthGuard an unauthenticated API request cannot reach this point. Note that
     * the skip fails open: a custom EntityAccessControlStrategy which admits sessionless requests
     * would bypass this check.
     */
    private assertHasPermissionOnChannel(ctx: RequestContext, channelId: ID, permissions: Permission[]) {
        if (!ctx.session?.user) {
            return;
        }
        if (ctx.userHasPermissions([Permission.SuperAdmin])) {
            return;
        }
        if (!permissions.some(permission => ctx.userHasPermissions([permission], channelId))) {
            throw new ForbiddenError();
        }
    }

    /**
     * @description
     * Type guard method which returns true if the given entity is an
     * instance of a class which implements the {@link ChannelAware} interface.
     */
    public isChannelAware(entity: VendureEntity): entity is VendureEntity & ChannelAware {
        const entityType = Object.getPrototypeOf(entity).constructor;
        return isChannelAwareMetadata(this.connection.rawConnection.getMetadata(entityType));
    }

    /**
     * The CustomerPool named by a Channel input, if any. A pool is shared by Stores, so only a
     * global context may choose one.
     */
    private async getInputCustomerPool(
        ctx: RequestContext,
        customerPoolId: ID | null | undefined,
    ): Promise<CustomerPool | undefined> {
        if (customerPoolId == null) {
            return;
        }
        assertGlobalContext(ctx);
        return this.connection.getEntityOrThrow(ctx, CustomerPool, customerPoolId);
    }

    /** The Store has the Channel's id. Its mirror row must already exist. */
    private async setStorePool(ctx: RequestContext, storeId: ID, poolId: ID) {
        await this.connection.getRepository(ctx, Store).update(storeId, { poolId });
    }

    /**
     * The Customers and Orders of a Store belong to the accounts of its CustomerPool, so a Store
     * which has either, soft-deleted Customers included, cannot be moved to another pool. Nor can
     * a Store which links other accounts of the pool (see {@link StoreLink}), or whose PriceLists
     * target the pool's Customers or CustomerGroups.
     */
    private async assertCustomerPoolCanChange(ctx: RequestContext, channelId: ID, newPoolId: ID) {
        const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id: channelId } });
        if (store && idsAreEqual(store.poolId, newPoolId)) {
            return;
        }
        // The Store has the Channel's id
        const customerCount = await this.connection
            .getRepository(ctx, CustomerStore)
            .count({ where: { storeId: channelId } });
        // An Order belongs to the Store by its storeId or Market, or, until those are set, its Channels
        const orderCount = await this.ordersOfStore(ctx, channelId)
            .leftJoin('order.channels', 'channel')
            .orWhere('channel.id = :storeId')
            .getCount();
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
            if (
                isLink &&
                (await manager.getRepository(metadata.target).exists({ where: { storeId: channelId } }))
            ) {
                linkTables.push(metadata.tableName);
            }
        }
        const hasPoolTargets = await this.connection
            .getRepository(ctx, PriceListTarget)
            .createQueryBuilder('target')
            .innerJoin('target.priceList', 'priceList')
            .where('priceList.ownerStoreId = :channelId', { channelId })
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

    private findChannel(
        repository: Repository<Channel>,
        where: FindOptionsWhere<Channel>,
    ): Promise<Channel | undefined> {
        return repository
            .findOne({ where, relations: { defaultShippingZone: true, defaultTaxZone: true } })
            .then(result => result ?? undefined);
    }

    /**
     * Cached entries are shared by every request in the process, so they are loaded outside of
     * any transaction. A caller inside a transaction still uses a loaded cached Channel, but on a miss it
     * loads through its own transaction and does not store the result, so it does not wait for a
     * second pool connection while holding one. The shared cache is filled in the background instead.
     * Resolved misses are ignored inside a transaction. A transaction which has written a Channel
     * skips the cache entirely, so it always sees its own writes and never shares them with other
     * requests.
     *
     * Loads go to the repository directly rather than through `TransactionalConnection.getRepository(ctx)`,
     * because resolving a Channel is not subject to the {@link EntityAccessControlStrategy}, and
     * the result must not depend on whether the cache was warm. They also read from the master,
     * so that replica lag right after a write is not cached for the whole TTL.
     */
    private cached<T>(
        ctx: RequestContext | undefined,
        cache: Map<string, CacheEntry<T>>,
        key: string,
        load: (repository: Repository<Channel>) => Promise<T>,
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
            if (this.channelWriters.has(transactionManager)) {
                return load(transactionManager.getRepository(Channel));
            }
            const cachedHit = cache.get(key);
            if (cachedHit && now < cachedHit.expires) {
                // A load still in flight needs a second pool connection, so waiting for it while
                // holding the transaction's connection could exhaust the pool
                return cachedHit.resolved ? cachedHit.value : load(transactionManager.getRepository(Channel));
            }
            const cachedMiss = missCache?.get(key);
            if (!cachedMiss || now >= cachedMiss.expires) {
                // Fill the shared cache in the background, so that callers which only ever run
                // inside a transaction do not query the database on every call
                void this.fill(cache, key, load, now, maxSize, missCache, isCacheable);
            }
            return load(transactionManager.getRepository(Channel));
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
        load: (repository: Repository<Channel>) => Promise<T>,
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

    private async loadFromMaster<T>(load: (repository: Repository<Channel>) => Promise<T>): Promise<T> {
        const queryRunner = this.connection.rawConnection.createQueryRunner('master');
        try {
            return await load(queryRunner.manager.getRepository(Channel));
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
            this.channelWriters.add(transactionManager);
        }
        this.countCache.clear();
        this.defaultChannelCache.clear();
        this.tokenCache.clear();
        this.missCache.clear();
        this.storeMirrorCache.clear();
        this.storeMarketsCache.clear();
        this.storeSalesChannelsCache.clear();
        this.salesChannelTokenCache.clear();
        this.salesChannelMissCache.clear();
        this.storeCountCache.clear();
        this.onlyStoreCache.clear();
        this.storeChannelCache.clear();
        this.storeChannelMissCache.clear();
        this.sellerCache.clear();
        this.sellerMissCache.clear();
        this.catalogLinksCache.clear();
        this.clearSellerStoreCache();
    }

    private clearSellerStoreCache() {
        this.sellerStoreCache.clear();
        this.sellerStoreMissCache.clear();
    }

    /**
     * There must always be a default Channel. If none yet exists, this method creates one.
     * Also ensures the default Channel token matches the defaultChannelToken config setting.
     */
    /**
     * Creates the default Channel, or sets its token, with its Seller and its Store, Market and
     * SalesChannel, in one transaction. The server and the worker may start together on a new
     * database: neither one's startup check then sees a Channel without its rows, and the one
     * which loses the race gets a write conflict. It carries on if the other has written the
     * default Channel and its rows, and otherwise writes again: the winner may have been a
     * startup check which wrote the rows of other Channels.
     */
    private async ensureDefaultChannelExists() {
        const attempts = 3;
        for (let attempt = 1; ; attempt++) {
            try {
                await this.connection.rawConnection.transaction(manager => this.writeDefaultChannel(manager));
                // The Store count may have been read before the default Store existed
                this.clearCache();
                return;
            } catch (e) {
                if (!isWriteConflict(e) || attempt === attempts) {
                    throw e;
                }
                if (await this.defaultChannelIsMirrored()) {
                    this.clearCache();
                    return;
                }
            }
        }
    }

    private async writeDefaultChannel(manager: EntityManager) {
        const { defaultChannelToken } = this.configService;
        const repository = manager.getRepository(Channel);
        let defaultChannel = await repository.findOne({
            where: {
                code: DEFAULT_CHANNEL_CODE,
            },
            relations: { seller: true },
        });

        let writeMirror = false;
        let createdDefaultChannel = false;
        if (!defaultChannel) {
            writeMirror = true;
            createdDefaultChannel = true;
            defaultChannel = new Channel({
                code: DEFAULT_CHANNEL_CODE,
                defaultLanguageCode: this.configService.defaultLanguageCode,
                availableLanguageCodes: [this.configService.defaultLanguageCode],
                pricesIncludeTax: false,
                defaultCurrencyCode: CurrencyCode.USD,
                availableCurrencyCodes: [CurrencyCode.USD],
                token: defaultChannelToken,
            });
        } else if (defaultChannelToken && defaultChannel.token !== defaultChannelToken) {
            writeMirror = true;
            defaultChannel.token = defaultChannelToken;
            await repository.save(defaultChannel, { reload: false });
        }
        if (!defaultChannel.seller) {
            const seller = await manager.getRepository(Seller).find();
            if (seller.length === 0) {
                throw new InternalServerError('No Sellers were found. Could not initialize default Channel.');
            }
            defaultChannel.seller = seller[0];
            await repository.save(defaultChannel, { reload: false });
        }
        if (writeMirror) {
            // Other Channels of an existing database are mirrored by the migration helper, which
            // the startup check in the InitializerService asks for.
            // save() with reload: false does not set the id of a new Channel, so it is read back.
            const { id } = await repository.findOneOrFail({
                where: { code: DEFAULT_CHANNEL_CODE },
                select: { id: true },
            });
            await writeStoreMirror(manager, [id]);
            if (createdDefaultChannel) {
                // The first Store of a new install sells the whole global catalog. Stores mirrored
                // from other Channels, or from the default Channel of an existing database, start
                // with SELECTED.
                await manager
                    .createQueryBuilder()
                    .update(Store)
                    .set({ globalCatalog: StoreGlobalCatalog.ALL })
                    .where('id = :id', { id })
                    .execute();
            }
        }
    }

    /** Whether the default Channel exists, with its token and its Store, Market and SalesChannel. */
    private async defaultChannelIsMirrored(): Promise<boolean> {
        const manager = this.connection.rawConnection.manager;
        const defaultChannel = await manager
            .getRepository(Channel)
            .findOne({ where: { code: DEFAULT_CHANNEL_CODE }, select: { id: true, token: true } });
        const { defaultChannelToken } = this.configService;
        if (!defaultChannel || (defaultChannelToken && defaultChannel.token !== defaultChannelToken)) {
            return false;
        }
        const drift = await findStoreMirrorDrift(manager);
        return !drift.some(d => d.kind !== 'orphaned' && idsAreEqual(d.id, defaultChannel.id));
    }

    /**
     * A Zone which the given Store may use: a global one, or one owned by that Store. When no
     * `storeId` is given (as for a new Channel with no Store yet), only global Zones are allowed.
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
     * A Zone which the Channel may use as a default: a global one, or one of the Channel's Store.
     * A new Channel has no Store yet, so it takes global Zones only.
     */
    private getDefaultZoneOrThrow(ctx: RequestContext, zoneId: ID, channelId?: ID): Promise<Zone> {
        const storeId = channelId == null ? undefined : getStoreIdOfChannel(channelId);
        return this.getStoreZoneOrThrow(ctx, zoneId, storeId);
    }

    private async validateDefaultLanguageCode(
        ctx: RequestContext,
        input: CreateChannelInput | UpdateChannelInput,
    ): Promise<LanguageNotAvailableError | undefined> {
        if (input.defaultLanguageCode) {
            const availableLanguageCodes = await this.globalSettingsService
                .getSettings(ctx)
                .then(s => s.availableLanguages);
            if (!availableLanguageCodes.includes(input.defaultLanguageCode)) {
                return new LanguageNotAvailableError({ languageCode: input.defaultLanguageCode });
            }
        }
    }
}
