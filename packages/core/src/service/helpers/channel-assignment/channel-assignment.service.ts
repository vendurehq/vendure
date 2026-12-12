import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';
import {
    EntityMetadata,
    FindOptionsRelations,
    FindOptionsWhere,
    In,
    IsNull,
    SelectQueryBuilder,
} from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { InternalServerError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { getStoreScopedCustomFields } from '../../../config/custom-field/custom-field-types';
import { Logger } from '../../../config/logger/vendure-logger';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import {
    getAssignmentScopeId,
    requireAssignmentScopeId,
} from '../../../entity/channel-assignment/assignment-scope-id';
import type {
    ChannelAssignment,
    StoreAssignment,
} from '../../../entity/channel-assignment/channel-assignment';
import {
    getAssignmentScopeIdProperty,
    getChannelAssignmentEntities,
    getListedWhen,
    LOADED_CHANNEL_ASSIGNMENT_PROPERTY,
    RegisteredAssignmentEntityOptions,
} from '../../../entity/channel-assignment/channel-assignment-registry';
import {
    ChannelCustomFieldsOptions,
    registerChannelCustomFieldsStore,
    unregisterChannelCustomFieldsStore,
} from '../../../entity/channel-assignment/channel-custom-fields';
import { Channel } from '../../../entity/channel/channel.entity';
import { Store, StoreGlobalCatalog } from '../../../entity/store/store.entity';
import type { StoreListingChange } from '../../../event-bus/events/store-listing-change';

import {
    getStoreIdsOf,
    restrictToChannel,
    StoreCatalogCondition,
    storeCatalogCondition,
    storeCatalogConditionOrThrow,
    StoreMembershipOptions,
} from './store-catalog-membership';

/**
 * Describes how a ChannelAware entity's channel assignment rows are stored.
 */
export interface ChannelAssignmentMetadata {
    /** The assignment entity: a channel assignment entity, or a Store assignment entity such as `ProductStore` */
    target: Type<AnyAssignment>;
    /** The relation to the owning entity, e.g. `product` */
    entityProperty: string;
    /** The property holding the owning entity's id, e.g. `productId` */
    entityIdProperty: string;
    /**
     * The property holding the id of the row's Channel (`channelId`), or of its Store (`storeId`)
     * for a {@link StoreAssignment}.
     */
    scopeIdProperty: 'channelId' | 'storeId';
    /** The ChannelAware entity, e.g. `Product` */
    entityType: Type<any>;
    /**
     * The top-level properties holding per-channel data, e.g. `['enabled']`. Columns in an
     * embedded (such as `customFields`) are grouped under the embedded's property.
     */
    dataProperties: string[];
    /** Relation paths inside the data properties, e.g. `['customFields.featuredAsset']` */
    dataRelations: string[];
    /**
     * The `unique` Store-scoped custom fields, e.g. `['channelSku']`. They are unique within each
     * Channel, so they are not copied to a newly assigned Channel.
     */
    uniqueCustomFields: string[];
    /**
     * How the rows are stored: in the junction table of the entity's `channels` relation, or in a
     * table of their own, such as {@link Listing}.
     */
    storage: 'junction' | 'entity';
    /**
     * Columns which are NULL on every row of the entity's assignments, e.g. `sellerId` for the shop's
     * own Listings. Every read and write adds them to its conditions.
     */
    rowFilter: Record<string, null>;
    /**
     * The column which says whether a row lists the entity in its Store, its value when it does, and
     * the value which takes the entity off sale.
     */
    listedWhen: { property: string; listed: unknown; offSale: unknown };
    /**
     * The rows only hold Store-scoped custom field values: a Store without a row reads the defaults,
     * and the first write inserts the row. See `RegisteredAssignmentEntityOptions.valuesOnly`.
     */
    valuesOnly: boolean;
}

type AnyEntity = Type<any>;

/**
 * A row of a channel assignment entity or of a Store assignment entity.
 */
export type AnyAssignment = ChannelAssignment | StoreAssignment;

export type { StoreCatalogCondition, StoreMembershipOptions } from './store-catalog-membership';

type AssignmentKeys = 'channelId' | 'channel' | 'storeId' | 'store';

export { LOADED_CHANNEL_ASSIGNMENT_PROPERTY };

/**
 * @description
 * Reads and writes the channel assignment rows of {@link ChannelAware} entities: one row per
 * (entity, Channel), holding the data which belongs to the entity in that Channel. See
 * {@link ChannelAssignment}.
 *
 * This service is generic: it works for any ChannelAware entity which has a channel assignment
 * entity declared with {@link ChannelAssignmentEntity}, or a Store assignment entity declared with
 * {@link StoreAssignmentEntity}. A Store assignment row is keyed by its Store, and each Store has the
 * id of the Channel it mirrors, so the `channelId` arguments below also name the Store of those rows.
 *
 * Reads of single rows made in the same tick are batched into one query per entity type and
 * Channel, so GraphQL field resolvers can read per-channel data without N+1 queries. Results are
 * not cached, so a read always sees the current rows.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class ChannelAssignmentService implements OnApplicationBootstrap, OnApplicationShutdown {
    private readonly metadataCache = new Map<AnyEntity, ChannelAssignmentMetadata | null>();
    private storeScopedFieldsByType?: Map<AnyEntity, StoreScopedFields>;
    /**
     * The JSON of the Store-scoped values set on a `customFields` object when it was loaded, so that
     * persistChannelCustomFields() only writes values which have changed since.
     */
    private readonly loadedChannelValues = new WeakMap<object, Record<string, string>>();

    constructor(
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
        private configService: ConfigService,
    ) {}

    /**
     * Fails fast if a channel assignment entity and its junction table don't match. See
     * {@link validateChannelAssignmentMetadata}.
     */
    onApplicationBootstrap() {
        validateChannelAssignmentMetadata(this.connection.rawConnection.entityMetadatas);
        // Serves `getChannelCustomFields()` on entities such as Product, and the reads and writes of
        // Store-scoped custom fields by the TransactionalConnection
        registerChannelCustomFieldsStore(this);
    }

    onApplicationShutdown() {
        unregisterChannelCustomFieldsStore(this);
    }

    /**
     * @description
     * Returns how the channel assignment rows of the given entity type are stored, or `undefined` if
     * the entity has no channel assignment entity.
     */
    getMetadata(entityType: AnyEntity): ChannelAssignmentMetadata | undefined {
        if (!this.metadataCache.has(entityType)) {
            this.metadataCache.set(entityType, this.resolveMetadata(entityType) ?? null);
        }
        return this.metadataCache.get(entityType) ?? undefined;
    }

    /**
     * @description
     * Returns the assignment row of the entity in the given Channel (defaults to the active
     * Channel), or `undefined` if the entity is not assigned to that Channel. Calls made in the
     * same tick are batched into one query.
     *
     * If an entity is passed which was loaded by a ListQueryBuilder list with the
     * `loadChannelAssignment` option, scoped to the same Channel, the row loaded with it is
     * returned without a query.
     */
    getAssignment<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityOrId: ID | { id: ID },
        // The context's Store by default. A context without one, such as a global one with
        // several Stores, has no row.
        channelId: ID | undefined = getAssignmentScopeId(ctx),
    ): Promise<T | undefined> {
        if (channelId == null) {
            return Promise.resolve(undefined);
        }
        if (typeof entityOrId === 'object') {
            const loaded = this.getLoadedAssignment<T>(entityType, entityOrId, channelId);
            if (loaded) {
                return Promise.resolve(loaded);
            }
        }
        const entityId = typeof entityOrId === 'object' ? entityOrId.id : entityOrId;
        return this.loadBatched(
            ctx,
            `ChannelAssignmentService.${entityType.name}`,
            channelId,
            entityId,
            ids => this.getAssignments<T>(ctx, entityType, ids, channelId),
        );
    }

    /**
     * Loads the value of one entity id with `load`, batching the calls made in the same tick for
     * the same `cacheKey` and Store (or Channel) into one call.
     */
    private loadBatched<V>(
        ctx: RequestContext,
        cacheKey: string,
        scopeId: ID,
        entityId: ID,
        load: (ids: string[]) => Promise<Map<string, V>>,
    ): Promise<V | undefined> {
        const batch = this.getBatch(ctx, cacheKey, scopeId);
        const key = String(entityId);
        let promise = batch.pending.get(key);
        if (!promise) {
            promise = new Promise((resolve, reject) => batch.queue.push({ id: key, resolve, reject }));
            batch.pending.set(key, promise);
            if (!batch.scheduled) {
                batch.scheduled = true;
                process.nextTick(() => this.flush(batch, load));
            }
        }
        return promise as Promise<V | undefined>;
    }

    /**
     * @description
     * Returns the assignment rows of the given entities in one Channel, keyed by entity id.
     */
    async getAssignments<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        // The context's Store by default. A context without one, such as a global one with
        // several Stores, has no rows.
        channelId: ID | undefined = getAssignmentScopeId(ctx),
    ): Promise<Map<string, T>> {
        const meta = this.getMetadataOrThrow(entityType);
        if (!entityIds.length || channelId == null) {
            return new Map();
        }
        requireChannelId(channelId);
        const rows = await this.connection.getRepository(ctx, meta.target).find({
            where: rowWhere(meta, In(entityIds), channelId),
        });
        return new Map(rows.map((row: any) => [String(row[meta.entityIdProperty]), row as T]));
    }

    /**
     * @description
     * Returns the ids of the given entities which the Store lists. A Product, ProductVariant or
     * Collection is listed when it is a member of the Store and its row there, if it has one, lists
     * it: see {@link ChannelAssignmentService.storeCatalogCondition}. Any other entity is listed when
     * it has a row in the Store. ProductStoreEvent, CollectionStoreEvent and {@link ListingEvent}
     * report it before and after a change. Pass another `condition` for the ids which meet it
     * instead, such as `offered`, which a Seller's Listing meets too.
     *
     * @since 4.0.0
     */
    async getIdsListedInStore(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeId: ID,
        condition: StoreCatalogCondition = 'listed',
    ): Promise<Set<string>> {
        if (!entityIds.length) {
            return new Set();
        }
        const qb = this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder('entity')
            .select('entity.id', 'id')
            .where('entity.id IN (:...ids)', { ids: entityIds });
        const listed = storeCatalogCondition(qb, entityType, 'entity', storeId, condition);
        if (!listed) {
            return new Set((await this.getAssignments(ctx, entityType, entityIds, storeId)).keys());
        }
        const rows: Array<{ id: ID }> = await qb.andWhere(listed).getRawMany();
        return new Set(rows.map(row => String(row.id)));
    }

    /**
     * @description
     * Adds the parameters of an SQL condition to the query, and returns the condition: that the
     * Product, ProductVariant or Collection at `alias` is a member of the Store (`'member'`), or is
     * listed in it (`'listed'`). Returns undefined for any other entity.
     *
     * - A member has a row in the Store, or is owned by the Store, or is global (has no owner) and
     *   the Store's `globalCatalog` is `ALL`. A ProductVariant has no owner of its own: its Product's
     *   owner decides, and its row is the shop's {@link Listing}. The Admin API lists and finds the
     *   members of a Store.
     * - A member is listed unless its row in the Store takes it off sale: `enabled: false` for a
     *   Product or Collection, a Listing that is not `APPROVED` for a ProductVariant. The Shop API
     *   also requires the entity's own `enabled` flag, where it has one.
     *
     * When `ctx` is an API request's context in the Store, the condition takes the Store's
     * `globalCatalog` from `ctx.store` rather than reading the Store's row, which gives a simpler
     * plan for a `SELECTED` Store. That value can be up to `channelCacheTtl` old on another
     * instance after the Store changes. A job's context always reads the row. Leave `ctx` out
     * where the condition must see a change made earlier in the same request.
     *
     * @since 4.0.0
     */
    storeCatalogCondition(
        qb: SelectQueryBuilder<any>,
        entityType: AnyEntity,
        alias: string,
        storeId: ID,
        condition: StoreCatalogCondition,
        ctx?: RequestContext,
    ): string | undefined {
        return storeCatalogCondition(
            qb,
            entityType,
            alias,
            storeId,
            condition,
            knownGlobalCatalog(ctx, storeId),
        );
    }

    /**
     * @description
     * Reads which of the given entities the Store lists now, and returns a function which reads it
     * again after a change. That resolves to a function which gives an entity's
     * {@link StoreListingChange} by its id.
     * ProductStoreEvent and CollectionStoreEvent report these changes.
     *
     * @example
     * ```ts
     * const listingChanges = await channelAssignmentService.trackStoreListing(ctx, Product, ids, store.id);
     * // ...assign or remove the Products...
     * const changeOf = await listingChanges();
     * changeOf(product.id); // { before: true, after: false }
     * ```
     *
     * @since 4.0.0
     */
    async trackStoreListing(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeId: ID,
    ): Promise<() => Promise<(entityId: ID) => StoreListingChange>> {
        const before = await this.getIdsListedInStore(ctx, entityType, entityIds, storeId);
        return async () => {
            const after = await this.getIdsListedInStore(ctx, entityType, entityIds, storeId);
            return entityId => ({ before: before.has(String(entityId)), after: after.has(String(entityId)) });
        };
    }

    /**
     * @description
     * Returns the value of the column which says whether each of the given entities is listed in
     * the Store (see {@link ChannelAssignmentService.getMetadata}), keyed by entity id: a
     * ProductVariant's {@link Listing} status, or a Product's `enabled`. An entity which the Store
     * lists without a row has the listed value, such as `APPROVED`. An entity which is not a member
     * of the Store is left out.
     *
     * @internal
     */
    async getListedValuesInStore(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeId: ID,
    ): Promise<Map<string, unknown>> {
        const { listedWhen } = this.getMetadataOrThrow(entityType);
        const rows = await this.getAssignments<any>(ctx, entityType, entityIds, storeId);
        const result = new Map<string, unknown>([...rows].map(([id, row]) => [id, row[listedWhen.property]]));
        const withoutRow = entityIds.filter(id => !rows.has(String(id)));
        const implicit = await this.getStoreIdsWithImplicitMembership(ctx, entityType, withoutRow, [storeId]);
        for (const [id, storeIds] of implicit) {
            if (storeIds.length) {
                result.set(id, listedWhen.listed);
            }
        }
        return result;
    }

    /**
     * @description
     * Like {@link ChannelAssignmentService.trackStoreListing}, but gives the value of the column
     * which says whether each entity is listed, from
     * {@link ChannelAssignmentService.getListedValuesInStore}: `null` for an entity which is not a
     * member of the Store. {@link ListingEvent} reports a ProductVariant's Listing status this way.
     *
     * @internal
     */
    async trackListedValues<V>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeId: ID,
    ): Promise<() => Promise<(entityId: ID) => { before: V | null; after: V | null }>> {
        const read = () => this.getListedValuesInStore(ctx, entityType, entityIds, storeId);
        const before = await read();
        return async () => {
            const after = await read();
            return entityId => ({
                before: (before.get(String(entityId)) as V | undefined) ?? null,
                after: (after.get(String(entityId)) as V | undefined) ?? null,
            });
        };
    }

    /**
     * @description
     * Limits the query to the entities at `alias` which are in the Channel: for a Product,
     * ProductVariant or Collection, the members of the Store with the Channel's id (see
     * {@link ChannelAssignmentService.storeCatalogCondition}); for any other ChannelAware entity,
     * those assigned to the Channel.
     *
     * @since 4.0.0
     */
    restrictToChannel(
        qb: SelectQueryBuilder<any>,
        entityType: AnyEntity,
        alias: string,
        channelId: ID,
    ): void {
        restrictToChannel(qb, entityType, alias, channelId);
    }

    /**
     * @description
     * Like {@link ChannelAssignmentService.storeCatalogCondition}, but throws for an entity other
     * than a Product, ProductVariant or Collection.
     *
     * @since 4.0.0
     */
    storeCatalogConditionOrThrow(
        qb: SelectQueryBuilder<any>,
        entityType: AnyEntity,
        alias: string,
        storeId: ID,
        condition: StoreCatalogCondition,
        ctx?: RequestContext,
    ): string {
        return storeCatalogConditionOrThrow(
            qb,
            entityType,
            alias,
            storeId,
            condition,
            knownGlobalCatalog(ctx, storeId),
        );
    }

    /**
     * @description
     * Returns the ids of the Stores of which each of the given Products or Collections is a member
     * (see {@link ChannelAssignmentService.storeCatalogCondition}), keyed by entity id, in one query.
     * Limited to the given Stores, if any. A Seller's `APPROVED` Listing makes a ProductVariant and
     * its Product members, unless `options.sellerOffers` is `false`.
     *
     * @since 4.0.0
     */
    getStoreIdsOfMembers(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeIds?: ID[],
        options?: StoreMembershipOptions,
    ): Promise<Map<string, string[]>> {
        return getStoreIdsOf(
            this.connection.getRepository(ctx, Store).manager,
            entityType,
            entityIds,
            'member',
            storeIds,
            options,
        );
    }

    /**
     * @description
     * Returns the Channels of the Stores of which each of the given Products, Collections or
     * ProductVariants is a member, keyed by entity id. It does not check that the entities are in
     * the active Store.
     *
     * @since 4.0.0
     */
    async getChannelsOfMembers(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        relations?: FindOptionsRelations<Channel>,
        options?: StoreMembershipOptions,
    ): Promise<Map<string, Channel[]>> {
        const storeIds = await this.getStoreIdsOfMembers(ctx, entityType, entityIds, undefined, options);
        const allIds = [...new Set([...storeIds.values()].flat())];
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        const channels = allIds.length
            ? await this.connection.getRepository(ctx, Channel).find({ where: { id: In(allIds) }, relations })
            : [];
        return new Map(
            [...storeIds].map(([entityId, ids]) => [
                entityId,
                channels.filter(channel => ids.includes(String(channel.id))),
            ]),
        );
    }

    /**
     * @description
     * Returns the ids of the given Stores of which each of the given Products or Collections is a
     * member even without a row there, keyed by entity id: its owner Store, and every Store whose
     * `globalCatalog` is `ALL` if it is global. Deleting its row there would not take it out of the
     * Store, so it is taken off sale with a row with `enabled: false` instead.
     *
     * @since 4.0.0
     */
    getStoreIdsWithImplicitMembership(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeIds: ID[],
    ): Promise<Map<string, string[]>> {
        return getStoreIdsOf(
            this.connection.getRepository(ctx, Store).manager,
            entityType,
            entityIds,
            'implicit',
            storeIds,
        );
    }

    /**
     * @description
     * Puts the given Products or Collections back on sale in a Store which lists them without a
     * row, by setting `enabled: true` on their rows there. Removing one from such a Store wrote a
     * row with `enabled: false` (see `ChannelService.removeFromChannels()`). Disabling a Product in
     * the Store writes the same row, so this also undoes an earlier `enabledInChannel: false`.
     *
     * @since 4.0.0
     */
    async relistInStore(ctx: RequestContext, entityType: AnyEntity, entityIds: ID[], storeId: ID) {
        const implicit = await this.getStoreIdsWithImplicitMembership(ctx, entityType, entityIds, [storeId]);
        const rows = await this.getAssignments(ctx, entityType, entityIds, storeId);
        // Only rows which exist: without one, the entity is listed already
        const ids = [...implicit]
            .filter(([id, storeIds]) => storeIds.length && rows.has(id))
            .map(([id]) => id);
        const { property, listed } = this.getMetadataOrThrow(entityType).listedWhen;
        await this.update(ctx, entityType, ids, [storeId], { [property]: listed });
    }

    /**
     * Inserts the rows which the given entities lack in Stores of which they are members without a
     * row (see `getStoreIdsWithImplicitMembership()`), so that per-Store values such as `enabled`
     * or Store-scoped custom fields can be written there. A new row starts with the values a
     * member without a row reads: the column defaults, and the `defaultValue` of each Store-scoped
     * custom field, which is written explicitly because MySQL and MariaDB have no column default
     * for a list field.
     */
    private async insertMissingRowsOfImplicitMembers(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeIds: ID[],
    ) {
        const meta = this.getMetadataOrThrow(entityType);
        if (meta.scopeIdProperty !== 'storeId') {
            return;
        }
        const implicit = await this.getStoreIdsWithImplicitMembership(ctx, entityType, entityIds, storeIds);
        if (![...implicit.values()].some(ids => ids.length)) {
            return;
        }
        const rows = await this.connection.getRepository(ctx, meta.target).find({
            where: rowWhere(meta, In(entityIds), In(storeIds)),
        });
        for (const [entityId, implicitStoreIds] of implicit) {
            const storesMissingRow = implicitStoreIds.filter(
                storeId =>
                    !rows.some(
                        (row: any) =>
                            String(row[meta.entityIdProperty]) === entityId &&
                            String(row[meta.scopeIdProperty]) === storeId,
                    ),
            );
            await this.insertRows(ctx, entityType, entityId, storesMissingRow);
            await this.writeStoreScopedDefaults(ctx, entityType, entityId, storesMissingRow);
        }
    }

    private async writeStoreScopedDefaults(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        storeIds: ID[],
    ) {
        const columns = this.getStoreScopedFieldsByType().get(entityType)?.columns ?? [];
        const defaults = Object.entries(this.getStoreScopedDefaults(entityType)).filter(([name]) =>
            columns.includes(name),
        );
        if (!storeIds.length || !defaults.length) {
            return;
        }
        const meta = this.getMetadataOrThrow(entityType);
        // The Store-scoped custom fields are an embedded column of the assignment entity
        const values: Record<string, unknown> = { customFields: Object.fromEntries(defaults) };
        await this.connection
            .getRepository(ctx, meta.target)
            .update(rowWhere(meta, entityId, In(storeIds)), values);
    }

    /**
     * The entity's assignment row in the Store (or Channel), with its custom field relations, to
     * write Store-scoped custom field values to. A Product, ProductVariant or Collection can be in a
     * Store without a row there, as in a Store whose `globalCatalog` is `ALL`: it gets a row (an
     * override row) on the first write. `undefined` if the entity is not in the Store.
     */
    private async findOrInsertRowForValues(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        scopeId: ID,
    ): Promise<any> {
        const meta = this.getMetadataOrThrow(entityType);
        const findRow = () =>
            this.connection.getRepository(ctx, meta.target).findOne({
                where: rowWhere(meta, entityId, scopeId),
                relations: findOptionsArrayToObject(meta.dataRelations),
            });
        const row = await findRow();
        if (row) {
            return row;
        }
        if (meta.valuesOnly) {
            // A Store which reads the entity holds its values: they start as the defaults
            if (!(await this.getIdsReadByOwnerInStore(ctx, entityType, [entityId], scopeId)).length) {
                return;
            }
            await this.insertRows(ctx, entityType, entityId, [scopeId]);
            await this.writeStoreScopedDefaults(ctx, entityType, entityId, [scopeId]);
        } else {
            await this.insertMissingRowsOfImplicitMembers(ctx, entityType, [entityId], [scopeId]);
        }
        return (await findRow()) ?? undefined;
    }

    /**
     * @description
     * Returns the ids of the Channels, or of the Stores, in which the entity has an assignment row.
     *
     * @internal
     */
    async getScopeIdsOfRows(ctx: RequestContext, entityType: AnyEntity, entityId: ID): Promise<ID[]> {
        const meta = this.getMetadataOrThrow(entityType);
        const rows = await this.connection.getRepository(ctx, meta.target).find({
            where: rowWhere(meta, entityId),
            select: { [meta.scopeIdProperty]: true },
        });
        return rows.map((row: any) => row[meta.scopeIdProperty] as ID);
    }

    // The many-to-many channels relation of an entity whose assignments are a junction table
    private channelsRelation(ctx: RequestContext, entityType: AnyEntity, entityId: ID) {
        return this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('channels')
            .of(entityId);
    }

    /**
     * @description
     * Returns whether any entity matching `entityWhere` has an assignment row in the given Channel,
     * or Store, e.g. whether any variant of a Product has a shop {@link Listing} in a Store.
     * Members without a row are not counted.
     *
     * @internal
     */
    async hasRowsInScope<T>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityWhere: FindOptionsWhere<T>,
        scopeId: ID,
    ): Promise<boolean> {
        const meta = this.getMetadataOrThrow(entityType);
        const where: FindOptionsWhere<any> = {
            ...rowWhere(meta, undefined, scopeId),
            [meta.entityProperty]: entityWhere,
        };
        return this.connection.getRepository(ctx, meta.target).exists({ where });
    }

    /**
     * @description
     * Inserts the assignment rows of the entity in the given Channels, or Stores, with the column
     * defaults. A row which exists already is left as it is. It does not publish any event:
     * `ChannelService.assignToChannels()` assigns an entity and publishes the event.
     *
     * @internal
     */
    async insertRows(ctx: RequestContext, entityType: AnyEntity, entityId: ID, scopeIds: ID[]) {
        if (!scopeIds.length) {
            return;
        }
        const meta = this.getMetadataOrThrow(entityType);
        if (meta.storage === 'junction') {
            await this.channelsRelation(ctx, entityType, entityId).add(scopeIds);
            return;
        }
        await this.connection
            .getRepository(ctx, meta.target)
            .createQueryBuilder()
            .insert()
            .values(
                scopeIds.map(scopeId => ({
                    [meta.entityIdProperty]: entityId,
                    [meta.scopeIdProperty]: scopeId,
                    ...meta.rowFilter,
                })),
            )
            // A row inserted by a concurrent request since it was read is kept. updateEntity(false):
            // on MySQL and MariaDB an ignored row reports insertId 0, which TypeORM would re-select.
            .updateEntity(false)
            .orIgnore()
            .execute();
    }

    /**
     * @description
     * Deletes the assignment rows of the entity in the given Channels, or Stores. It does not publish
     * any event: `ChannelService.removeFromChannels()` removes an entity and publishes the event.
     *
     * @internal
     */
    async deleteRows(ctx: RequestContext, entityType: AnyEntity, entityId: ID, scopeIds: ID[]) {
        if (!scopeIds.length) {
            return;
        }
        const meta = this.getMetadataOrThrow(entityType);
        if (meta.storage === 'junction') {
            await this.channelsRelation(ctx, entityType, entityId).remove(scopeIds);
            return;
        }
        await this.connection.getRepository(ctx, meta.target).delete(rowWhere(meta, entityId, In(scopeIds)));
    }

    /**
     * @description
     * Returns the assignment rows of the given entities in every Channel they are assigned to,
     * keyed by entity id and then Channel id. Used e.g. by search indexers.
     */
    async getAssignmentsByChannel<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
    ): Promise<Map<string, Map<string, T>>> {
        const meta = this.getMetadataOrThrow(entityType);
        const result = new Map<string, Map<string, T>>();
        if (!entityIds.length) {
            return result;
        }
        const rows = await this.connection.getRepository(ctx, meta.target).find({
            where: rowWhere(meta, In(entityIds)),
        });
        for (const row of rows as any[]) {
            const key = String(row[meta.entityIdProperty]);
            const byChannel = result.get(key) ?? new Map<string, T>();
            byChannel.set(String(row[meta.scopeIdProperty]), row);
            result.set(key, byChannel);
        }
        return result;
    }

    /**
     * @description
     * Updates the data columns of existing assignment rows. Never assigns an entity to a Channel.
     * Throws if `values` contains anything but per-channel data properties (see
     * {@link assertWritable}).
     */
    async update<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        channelIds: ID[],
        values: Partial<Omit<T, AssignmentKeys>>,
    ): Promise<void> {
        const meta = this.assertWritable(entityType, values);
        if (!entityIds.length || !channelIds.length || !Object.keys(values).length) {
            return;
        }
        // A Product, ProductVariant or Collection can be in a Store without a row there
        await this.insertMissingRowsOfImplicitMembers(ctx, entityType, entityIds, channelIds);
        await this.connection
            .getRepository(ctx, meta.target)
            .update(rowWhere(meta, In(entityIds), In(channelIds)), values);
    }

    /**
     * @description
     * Throws unless every key of `values` is a per-channel data property of the entity's channel
     * assignment entity. The key columns (entity id, Channel id) define the assignment itself and
     * are changed via `ChannelService.assignToChannels()` / `removeFromChannels()`.
     */
    assertWritable(entityType: AnyEntity, values: object): ChannelAssignmentMetadata {
        const meta = this.getMetadataOrThrow(entityType);
        const invalid = Object.keys(values).filter(key => !meta.dataProperties.includes(key));
        if (invalid.length) {
            throw new InternalServerError(
                `Cannot write ${invalid.map(k => `"${k}"`).join(', ')} on ${meta.target.name}. ` +
                    `Writable per-channel properties: ${meta.dataProperties.map(k => `"${k}"`).join(', ') || 'none'}`,
            );
        }
        return meta;
    }

    /**
     * @description
     * Copies the data columns of the entity's assignment row in `fromChannelId` to its rows in
     * `toChannelIds`. Called by `ChannelService.assignToChannels()` so that an entity newly assigned
     * to a Channel starts with the data it has in a Channel it was already assigned to.
     *
     * `unique` Store-scoped custom fields are not copied: the value may already be used by another
     * entity in the target Channel, so the target row keeps its own value (the column default).
     */
    async copyAssignment(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        fromChannelId: ID,
        toChannelIds: ID[],
    ): Promise<void> {
        const meta = this.getMetadata(entityType);
        const targetChannelIds = toChannelIds.filter(id => String(id) !== String(fromChannelId));
        if (!meta || !meta.dataProperties.length || !targetChannelIds.length) {
            return;
        }
        const repo = this.connection.getRepository(ctx, meta.target);
        const where = (channelId: ID | ReturnType<typeof In>) => rowWhere(meta, entityId, channelId);
        const source = await repo.findOne({
            where: where(fromChannelId),
            relations: findOptionsArrayToObject(meta.dataRelations),
        });
        if (!source) {
            Logger.debug(
                `${entityType.name} ${String(entityId)} has no assignment in Channel ${String(fromChannelId)} to copy from`,
            );
            return;
        }
        const targets = await repo.find({
            where: where(In(targetChannelIds)),
            relations: findOptionsArrayToObject(meta.dataRelations),
        });
        for (const target of targets) {
            const ownCustomFields = (target as any).customFields;
            for (const property of meta.dataProperties) {
                (target as any)[property] = (source as any)[property];
            }
            if (meta.uniqueCustomFields.length && (source as any).customFields) {
                const customFields = { ...(source as any).customFields };
                for (const name of meta.uniqueCustomFields) {
                    customFields[name] = ownCustomFields?.[name] ?? null;
                }
                (target as any).customFields = customFields;
            }
        }
        await repo.save(targets, { reload: false });
    }

    /**
     * @description
     * Writes Store-scoped custom field values to the entity's assignment row in the given Store
     * (or, for Channel rows, Channel). Relation fields take the related entity (or `{ id }`), or
     * `null`. A global entity in a Store whose `globalCatalog` is `ALL` has no row there: the
     * first write inserts one (an override row), which makes it an explicit member of the Store,
     * so it stays in the Store if `globalCatalog` later becomes `SELECTED`.
     */
    async updateCustomFields(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        channelId: ID,
        values: Record<string, unknown>,
    ): Promise<void> {
        if (!Object.keys(values).length) {
            return;
        }
        requireChannelId(channelId);
        const meta = this.getMetadataOrThrow(entityType);
        const repo = this.connection.getRepository(ctx, meta.target);
        const row = await this.findOrInsertRowForValues(ctx, entityType, entityId, channelId);
        if (!row) {
            Logger.warn(
                `Store-scoped custom fields of ${entityType.name} ${String(entityId)} were not saved, ` +
                    `because it is not in the Store (or Channel) ${String(channelId)}`,
            );
            return;
        }
        row.customFields = { ...row.customFields, ...values };
        await repo.save(row, { reload: false });
    }

    /**
     * @description
     * Returns the values of the entity's Store-scoped custom fields in the active Store. A field
     * is `null` if the entity is not in the Store or the value is not set. Relation fields are
     * resolved separately, by the GraphQL relation resolver.
     *
     * Like {@link ChannelAssignmentService.getAssignment}, if an entity is passed which a
     * ListQueryBuilder list loaded with the `loadChannelAssignment` option, its row is used without
     * a query.
     */
    async getCustomFieldValues(
        ctx: RequestContext,
        entityName: string,
        entityOrId: ID | { id: ID } | undefined,
        fieldNames: string[],
    ): Promise<Record<string, unknown>> {
        const meta = this.getMetadataByEntityName(entityName);
        const entityId = typeof entityOrId === 'object' ? entityOrId?.id : entityOrId;
        const values =
            meta && entityOrId != null && entityId != null
                ? await this.getChannelCustomFields(ctx, meta.entityType, entityOrId)
                : undefined;
        const result: Record<string, unknown> = {};
        for (const name of fieldNames) {
            result[name] = values?.[name] ?? null;
        }
        return result;
    }

    /**
     * @description
     * Returns the values of the entity's Store-scoped custom fields in a Store (the active Store by
     * default; `options.channelId` is the id of the Store, or of the Channel for an entity with
     * Channel assignment rows), or `undefined` if the entity is not in that Store. An entity which
     * is in the Store without a row there, as a global Product is in a Store whose `globalCatalog`
     * is `ALL`, reads the fields' `defaultValue`s. Relation fields are only set if they are listed
     * in `options.relations`. A global context without a Store reads `undefined`, and one
     * without a Channel (e.g. `RequestContext.empty()`) throws unless a Store is given.
     *
     * Entities expose this as a typed method, e.g. `product.getChannelCustomFields(ctx)`. An entity
     * loaded with a RequestContext already has the values of its Store on `customFields`, so this
     * is for reading the values of another Store (`options.channelId`), loading relation fields,
     * or reading the values of an entity loaded without a RequestContext.
     *
     * Reads without relations made in the same tick are batched into one query, and reuse the row
     * loaded with the entity, if any.
     */
    async getChannelCustomFields(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityOrId: ID | { id: ID },
        options: ChannelCustomFieldsOptions<any> = {},
    ): Promise<Record<string, unknown> | undefined> {
        const meta = this.getMetadataOrThrow(entityType);
        const scopeId = options.channelId ?? getAssignmentScopeId(ctx);
        if (scopeId == null && ctx.channelId != null) {
            // A global context without a Store reads no Store-scoped values, as entity reads do
            return undefined;
        }
        const channelId = scopeId ?? requireAssignmentScopeId(ctx);
        const relations = (options.relations ?? []).map(name => `customFields.${name}`);
        const unknownRelations = relations.filter(path => !meta.dataRelations.includes(path));
        if (unknownRelations.length) {
            const names = unknownRelations.map(p => JSON.stringify(p)).join(', ');
            throw new InternalServerError(
                `${names} of ${entityType.name} is not a Store-scoped relation custom field`,
            );
        }
        const entityId = typeof entityOrId === 'object' ? entityOrId.id : entityOrId;
        let row: any;
        if (!relations.length) {
            row = await this.getAssignment(ctx, entityType, entityOrId, channelId);
        } else {
            row = await this.connection.getRepository(ctx, meta.target).findOne({
                where: rowWhere(meta, entityId, channelId),
                relations: findOptionsArrayToObject(relations),
            });
        }
        if (!row) {
            // A member of the Store without a row reads the values its first row will start with.
            // A copy, because callers in the same tick share the batch's result for the entity.
            const values = await this.loadBatched(
                ctx,
                `ChannelAssignmentService.withoutRow.${entityType.name}`,
                channelId,
                entityId,
                ids => this.getValuesOfMembersWithoutRow(ctx, entityType, ids, channelId),
            );
            return values && structuredClone(values);
        }
        // A copy, so that changing it does not change a row loaded with a list. Only the entity
        // type's Store-scoped values, not the assignment entity's own custom fields (a Listing's)
        const fields = this.getStoreScopedFieldsByType().get(entityType);
        const fieldNames = [
            ...(fields?.columns ?? []),
            ...(fields?.singleRelations ?? []),
            ...(fields?.listRelations ?? []),
        ];
        return Object.fromEntries(
            Object.entries(row.customFields ?? {}).filter(([name]) => fieldNames.includes(name)),
        );
    }

    /**
     * @description
     * Sets the values of the Store-scoped custom fields in the Store of `ctx` on the
     * `customFields` object of every entity in `result` which has Store-scoped custom fields,
     * including the entities of loaded relations (e.g. `order.lines[].productVariant.product`), so
     * that `product.customFields.storeNote` reads the value of that Store. Each entity type takes
     * one query, and rows already loaded by a ListQueryBuilder list are reused. An entity in the
     * Store without a row reads the `defaultValue`s, and one which is not in the Store, or read in a
     * context without a Store, reads `null`.
     *
     * The TransactionalConnection calls this after every read made with a RequestContext, so code
     * rarely needs to call it. Relation fields are not loaded, as with ordinary relation custom
     * fields, but the `<name>Id` of a single relation is set.
     *
     * @since 4.0.0
     */
    async applyChannelCustomFields(ctx: RequestContext, result: unknown): Promise<void> {
        const fieldsByType = this.getStoreScopedFieldsByType();
        if (ctx.channelId == null || !fieldsByType.size || result == null || typeof result !== 'object') {
            return;
        }
        const found = new Map<AnyEntity, Map<string, any[]>>();
        const visited = new Set<object>();
        const visit = (value: unknown) => {
            if (value == null || typeof value !== 'object' || visited.has(value)) {
                return;
            }
            visited.add(value);
            if (Array.isArray(value)) {
                value.forEach(visit);
                return;
            }
            if (!(value instanceof VendureEntity)) {
                // e.g. the `{ entities, raw }` result of getRawAndEntities()
                if ('entities' in value) {
                    visit((value as any).entities);
                }
                return;
            }
            const type = value.constructor as AnyEntity;
            if (fieldsByType.has(type) && value.id != null) {
                const byId = found.get(type) ?? new Map<string, any[]>();
                const key = String(value.id);
                byId.set(key, [...(byId.get(key) ?? []), value]);
                found.set(type, byId);
            }
            // Loaded relations, including relations inside customFields. Only own data properties:
            // getters are skipped, such as the @Calculated properties which the entity subscriber
            // defines on loaded entities (e.g. Order.discounts throws if its lines are not joined),
            // and the getters of Store-scoped names on customFields.
            for (const property of ownDataValues(value)) {
                if (property && typeof property === 'object') {
                    if (property instanceof VendureEntity || Array.isArray(property)) {
                        visit(property);
                    } else if (!(property instanceof Date)) {
                        for (const nested of ownDataValues(property)) {
                            if (nested instanceof VendureEntity || Array.isArray(nested)) {
                                visit(nested);
                            }
                        }
                    }
                }
            }
        };
        visit(result);
        for (const [type, byId] of found) {
            const names = fieldsByType.get(type)?.columns ?? [];
            // The Store of the rows; a global or Seller context without a Store reads null
            const scopeId = getAssignmentScopeId(ctx);
            const rows =
                scopeId == null ? new Map<string, any>() : await this.getRows(ctx, type, byId, scopeId);
            // Members without a row read the defaults, which only matter if a field has one
            const withoutRow = [...byId.keys()].filter(id => !rows.has(id));
            const defaults =
                scopeId == null || !Object.keys(this.getStoreScopedDefaults(type)).length
                    ? new Map<string, Record<string, unknown>>()
                    : await this.getValuesOfMembersWithoutRow(ctx, type, withoutRow, scopeId);
            for (const [id, entities] of byId) {
                const row = rows.get(id);
                const values = row?.customFields ?? defaults.get(id);
                for (const entity of entities) {
                    if (row) {
                        // So that getChannelCustomFields() and the GraphQL resolver reuse it
                        entity[LOADED_CHANNEL_ASSIGNMENT_PROPERTY] = row;
                    }
                    const customFields = entity.customFields ?? (entity.customFields = {});
                    const loaded: Record<string, string> = {};
                    for (const name of names) {
                        // An entity which is not in the Store, or read without a Store, reads null
                        customFields[name] = values?.[name] ?? null;
                        loaded[name] = JSON.stringify(customFields[name]);
                    }
                    this.loadedChannelValues.set(customFields, loaded);
                }
            }
        }
    }

    /**
     * The assignment rows in the Store (or Channel) of the entities found by
     * applyChannelCustomFields(), reusing the rows loaded with them.
     */
    private async getRows(
        ctx: RequestContext,
        type: AnyEntity,
        byId: Map<string, any[]>,
        scopeId: ID,
    ): Promise<Map<string, any>> {
        const rows = new Map<string, any>();
        const toLoad: string[] = [];
        for (const [id, entities] of byId) {
            const loaded = this.getLoadedAssignment(type, entities[0], scopeId);
            if (loaded) {
                rows.set(id, loaded);
            } else {
                toLoad.push(id);
            }
        }
        if (toLoad.length) {
            for (const [id, row] of await this.getAssignments(ctx, type, toLoad, scopeId)) {
                rows.set(id, row);
            }
        }
        return rows;
    }

    /**
     * The `defaultValue` of each Store-scoped custom field of the entity type which has one.
     */
    private getStoreScopedDefaults(type: AnyEntity): Record<string, unknown> {
        return Object.fromEntries(
            getStoreScopedCustomFields(this.configService.customFields, type.name)
                .filter(field => field.defaultValue !== undefined)
                .map(field => [field.name, field.defaultValue]),
        );
    }

    /**
     * The ids of the given entities, whose rows only hold values (`valuesOnly`), which the Store
     * reads by owner (see `restrictToChannel()`).
     */
    private async getIdsReadByOwnerInStore(
        ctx: RequestContext,
        type: AnyEntity,
        entityIds: ID[],
        storeId: ID,
    ): Promise<ID[]> {
        if (!entityIds.length) {
            return [];
        }
        const qb = this.connection
            .getRepository(ctx, type)
            .createQueryBuilder('readable')
            .select('readable.id', 'readableId')
            .where('readable.id IN (:...readableIds)', { readableIds: entityIds });
        restrictToChannel(qb, type, 'readable', storeId);
        // Raw rows: loading the entities would load their Store-scoped values, which call this again
        const rows: Array<{ readableId: ID }> = await qb.getRawMany();
        return rows.map(row => row.readableId);
    }

    /**
     * The Store-scoped custom field values of the given entities which are in the Store without a
     * row there, as global entities are in a Store whose `globalCatalog` is `ALL`, and as every
     * entity whose rows only hold values (`valuesOnly`) is: each field's `defaultValue`, `null`
     * without one, and `[]` for a list relation. They are what the row written on the first write
     * starts with. Entities which are not in the Store are left out.
     */
    private async getValuesOfMembersWithoutRow(
        ctx: RequestContext,
        type: AnyEntity,
        entityIds: ID[],
        scopeId: ID,
    ): Promise<Map<string, Record<string, unknown>>> {
        const result = new Map<string, Record<string, unknown>>();
        const fields = this.getStoreScopedFieldsByType().get(type);
        const meta = this.getMetadataOrThrow(type);
        if (!entityIds.length || !fields || meta.scopeIdProperty !== 'storeId') {
            return result;
        }
        const defaults = this.getStoreScopedDefaults(type);
        const values: Record<string, unknown> = {};
        for (const name of [...fields.columns, ...fields.singleRelations]) {
            values[name] = defaults[name] ?? null;
        }
        for (const name of fields.listRelations) {
            values[name] = [];
        }
        // Every Store which reads an entity whose rows only hold values has its values
        const implicit = meta.valuesOnly
            ? new Map(
                  (await this.getIdsReadByOwnerInStore(ctx, type, entityIds, scopeId)).map(id => [
                      String(id),
                      [scopeId],
                  ]),
              )
            : await this.getStoreIdsWithImplicitMembership(ctx, type, entityIds, [scopeId]);
        for (const [id, storeIds] of implicit) {
            if (storeIds.length) {
                // Each entity gets its own copy, so that changing a list or struct value changes
                // neither another entity nor the config
                result.set(id, structuredClone(values));
            }
        }
        return result;
    }

    /**
     * The Store-scoped custom fields of each entity type, from the `customFields` of its assignment
     * entity: the columns (including the `<name>Id` of single relations), and the relations. The
     * embedded can hold the assignment entity's own custom fields too, as a {@link Listing}'s, so
     * only the entity type's Store-scoped fields count.
     */
    private getStoreScopedFieldsByType(): Map<AnyEntity, StoreScopedFields> {
        if (!this.storeScopedFieldsByType) {
            const map = new Map<AnyEntity, StoreScopedFields>();
            const metadatas = this.connection.rawConnection.entityMetadatas;
            for (const [target, options] of getChannelAssignmentEntities()) {
                const metadata = metadatas.find(m => m.target === target);
                const embedded = metadata?.embeddeds.find(e => e.propertyName === 'customFields');
                if (!embedded) {
                    continue;
                }
                const names = new Set(
                    getStoreScopedCustomFields(
                        this.configService.customFields,
                        options.entity().name,
                    ).flatMap(f => [f.name, `${f.name}Id`]),
                );
                const relations = embedded.relations.filter(r => names.has(r.propertyName));
                const fields: StoreScopedFields = {
                    columns: embedded.columns.map(c => c.propertyName).filter(name => names.has(name)),
                    singleRelations: relations.filter(r => !r.isManyToMany).map(r => r.propertyName),
                    listRelations: relations.filter(r => r.isManyToMany).map(r => r.propertyName),
                };
                if (fields.columns.length || fields.listRelations.length) {
                    map.set(options.entity(), fields);
                }
            }
            this.storeScopedFieldsByType = map;
        }
        return this.storeScopedFieldsByType;
    }

    /**
     * @description
     * Writes the Store-scoped custom field values which code has changed on the `customFields` of
     * the given entities since they were loaded (see {@link ChannelAssignmentService.applyChannelCustomFields})
     * to their assignment rows in the Store of `ctx`. A single relation can be changed by setting
     * the related entity (or `null`) or its `<name>Id`, and a list relation by setting the array.
     * A global Product, ProductVariant or Collection in the Store without a row gets one. Throws if
     * a value changed and the context has no Store.
     *
     * The TransactionalConnection calls this after `save()` on a repository obtained with a
     * RequestContext. An entity which is not in the Store yet is skipped: entity services write the
     * values of their input once the entity is assigned.
     *
     * @since 4.0.0
     */
    async persistChannelCustomFields(
        ctx: RequestContext,
        result: unknown,
        entityType?: AnyEntity,
    ): Promise<void> {
        const fieldsByType = this.getStoreScopedFieldsByType();
        // A context without a Channel (e.g. RequestContext.empty(), as the FastImporter saves with)
        // writes its values with an explicit Store id, through updateStoreScopedFields()
        if (ctx.channelId == null || !fieldsByType.size || result == null) {
            return;
        }
        // Entities, or plain objects with an id saved with the repository of `entityType`
        const entities = (Array.isArray(result) ? result : [result]).filter(
            (e): e is { id: ID; customFields?: Record<string, any> } =>
                e != null && typeof e === 'object' && e.id != null,
        );
        for (const entity of entities) {
            const changes = this.getChangedStoreScopedValues(entity, entityType);
            if (!changes) {
                continue;
            }
            const { type, fields, customFields, loaded, values } = changes;
            const meta = this.getMetadataOrThrow(type);
            // A context without a Store has no row to write to: an error, not a lost value
            const channelId = requireAssignmentScopeId(ctx);
            const repo = this.connection.getRepository(ctx, meta.target);
            const row = await this.findOrInsertRowForValues(ctx, type, entity.id, channelId);
            if (!row) {
                continue;
            }
            row.customFields = { ...row.customFields, ...values };
            await repo.save(row, { reload: false });
            if (this.getLoadedAssignment(type, entity, channelId)) {
                // Replace the row loaded with the entity, which getChannelCustomFields() would reuse
                (entity as any)[LOADED_CHANNEL_ASSIGNMENT_PROPERTY] = row;
            }
            const written: Record<string, string> = { ...loaded };
            for (const name of fields.columns.filter(n =>
                Object.prototype.hasOwnProperty.call(customFields, n),
            )) {
                written[name] = JSON.stringify(customFields[name] ?? null);
            }
            for (const name of fields.singleRelations.filter(relation => relation in values)) {
                written[`${name}Id`] = JSON.stringify((values[name] as { id: ID } | null)?.id ?? null);
            }
            this.loadedChannelValues.set(customFields, written);
        }
    }

    /**
     * @internal
     * Throws, before anything is saved, if a Store-scoped custom field value changed on the
     * entities to save (see {@link ChannelAssignmentService.persistChannelCustomFields}) and the
     * context has no Store to write it to. The TransactionalConnection calls this before `save()`,
     * so that a save without a Store writes neither the entity nor its values.
     */
    assertChannelCustomFieldsWritable(ctx: RequestContext, input: unknown, entityType?: AnyEntity): void {
        if (ctx.channelId == null || input == null || !this.getStoreScopedFieldsByType().size) {
            return;
        }
        for (const entity of Array.isArray(input) ? input : [input]) {
            const changes =
                entity != null && typeof entity === 'object'
                    ? this.getChangedStoreScopedValues(entity, entityType)
                    : undefined;
            if (changes) {
                requireAssignmentScopeId(ctx);
            }
        }
    }

    /**
     * The Store-scoped custom field values which code has changed on the entity's `customFields`
     * since it was loaded, keyed by field name, with single relations as the related entity (or
     * `{ id }`, or `null`). `undefined` if there are none.
     */
    private getChangedStoreScopedValues(entity: object, entityType: AnyEntity | undefined) {
        const type = (entity instanceof VendureEntity ? entity.constructor : entityType) as AnyEntity;
        const fields = this.getStoreScopedFieldsByType().get(type);
        const customFields: Record<string, any> | undefined = (entity as any).customFields;
        if (!fields || !customFields) {
            return undefined;
        }
        const loaded = this.loadedChannelValues.get(customFields) ?? {};
        const has = (name: string) => Object.prototype.hasOwnProperty.call(customFields, name);
        const changed = (name: string) =>
            has(name) && JSON.stringify(customFields[name] ?? null) !== (loaded[name] ?? 'null');
        const values: Record<string, unknown> = {};
        for (const name of fields.singleRelations) {
            if (has(name) && customFields[name] !== undefined) {
                values[name] = customFields[name];
            } else if (changed(`${name}Id`)) {
                const id = customFields[`${name}Id`];
                values[name] = id == null ? null : { id };
            }
        }
        for (const name of fields.listRelations) {
            if (has(name) && Array.isArray(customFields[name])) {
                values[name] = customFields[name];
            }
        }
        for (const name of fields.columns) {
            const isRelationId = fields.singleRelations.some(relation => `${relation}Id` === name);
            if (!isRelationId && changed(name)) {
                values[name] = customFields[name];
            }
        }
        return Object.keys(values).length ? { type, fields, customFields, loaded, values } : undefined;
    }

    /**
     * @description
     * Leaves out of `values` (Store-scoped custom field values to write, keyed by field name, with
     * single relations given as the related entity or `null`) those which the entity's `customFields`
     * already holds as written to the Channel: by a `save()` through the TransactionalConnection (see
     * {@link ChannelAssignmentService.persistChannelCustomFields}), or as loaded. So that entity
     * services, which also write the values of their input, do not write them twice.
     *
     * @internal
     */
    withoutPersistedValues(
        ctx: RequestContext,
        entityType: AnyEntity,
        entity: object,
        channelId: ID,
        values: Record<string, unknown>,
    ): Record<string, unknown> {
        const customFields: object | undefined = (entity as any).customFields;
        const persisted = customFields && this.loadedChannelValues.get(customFields);
        const loadedScopeId = getAssignmentScopeId(ctx);
        // The tracked values are those of the context's Store
        if (!persisted || loadedScopeId == null || !idsAreEqual(channelId, loadedScopeId)) {
            return values;
        }
        const result: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(values)) {
            if (Array.isArray(value)) {
                // List relations are not tracked
                result[name] = value;
                continue;
            }
            const isRelation =
                (value != null && typeof value === 'object' && 'id' in value) || `${name}Id` in persisted;
            const json = isRelation
                ? JSON.stringify((value as { id: ID } | null)?.id ?? null)
                : JSON.stringify(value ?? null);
            if (persisted[isRelation ? `${name}Id` : name] !== json) {
                result[name] = value;
            }
        }
        return result;
    }

    /**
     * @description
     * Returns the custom field values to give a copy of the entity, as `customFields` input of its
     * create method, e.g. in an {@link EntityDuplicator}: its ordinary custom fields, plus its
     * Store-scoped ones in the active Channel. `unique` Store-scoped fields are left out, since
     * the copy is created in the same Channel.
     *
     * @since 4.0.0
     */
    async getCustomFieldsToCopy(
        ctx: RequestContext,
        entityType: AnyEntity,
        entity: { id: ID; customFields?: object },
    ): Promise<Record<string, unknown>> {
        const meta = this.getMetadata(entityType);
        const listRelations = this.getStoreScopedFieldsByType().get(entityType)?.listRelations ?? [];
        const channelValues = meta
            ? await this.getChannelCustomFields(ctx, entityType, entity, { relations: listRelations })
            : undefined;
        // Spreading copies only own properties, not the getters of Store-scoped names
        const result: Record<string, unknown> = { ...entity.customFields, ...channelValues };
        for (const name of listRelations) {
            // As create input, which takes list relations as `<name>Ids`
            const related = result[name];
            delete result[name];
            if (Array.isArray(related)) {
                result[`${name}Ids`] = related.map((item: { id: ID }) => item.id);
            }
        }
        for (const name of meta?.uniqueCustomFields ?? []) {
            delete result[name];
        }
        return result;
    }

    /**
     * @description
     * Like {@link ChannelAssignmentService.getMetadata}, looked up by entity name, e.g. `'Product'`.
     */
    getMetadataByEntityName(entityName: string): ChannelAssignmentMetadata | undefined {
        const dataSource = this.connection.rawConnection;
        return dataSource.hasMetadata(entityName)
            ? this.getMetadata(dataSource.getMetadata(entityName).target as AnyEntity)
            : undefined;
    }

    /**
     * @description
     * Like {@link ChannelAssignmentService.getMetadata}, but throws if the entity has no channel
     * assignment entity.
     */
    getMetadataOrThrow(entityType: AnyEntity): ChannelAssignmentMetadata {
        const meta = this.getMetadata(entityType);
        if (!meta) {
            throw new InternalServerError(`${entityType.name} has no channel assignment entity`);
        }
        return meta;
    }

    private resolveMetadata(entityType: AnyEntity): ChannelAssignmentMetadata | undefined {
        const found = findChannelAssignmentEntity(this.connection.rawConnection.entityMetadatas, entityType);
        if (!found) {
            return;
        }
        const { metadata: assignment, options } = found;
        const entityIdProperty = `${options.entityProperty}Id`;
        const scopeIdProperty = getAssignmentScopeIdProperty(options);
        const rowFilter = options.rowFilter ?? {};
        const keyProperties = new Set([entityIdProperty, scopeIdProperty, ...Object.keys(rowFilter)]);
        const dataProperties = new Set<string>();
        for (const column of assignment.columns) {
            if (
                column.isPrimary ||
                column.isCreateDate ||
                column.isUpdateDate ||
                column.generatedType ||
                keyProperties.has(column.propertyName)
            ) {
                continue;
            }
            if (column.embeddedMetadata) {
                dataProperties.add(column.embeddedMetadata.propertyName);
            } else if (!column.relationMetadata) {
                dataProperties.add(column.propertyName);
            }
        }
        // A many-to-many relation (a `list: true` relation custom field) has no column on the
        // assignment table, only a junction table, but is still part of its embedded.
        for (const relation of assignment.relations) {
            if (relation.embeddedMetadata) {
                dataProperties.add(relation.embeddedMetadata.propertyName);
            }
        }
        return {
            target: assignment.target as Type<AnyAssignment>,
            entityType,
            entityProperty: options.entityProperty,
            entityIdProperty,
            scopeIdProperty,
            dataProperties: Array.from(dataProperties),
            dataRelations: assignment.relations.filter(r => r.embeddedMetadata).map(r => r.propertyPath),
            uniqueCustomFields: assignment.indices
                .filter(index => index.isUnique)
                .flatMap(index => index.columns)
                .filter(column => column.embeddedMetadata?.propertyName === 'customFields')
                .map(column => column.propertyName),
            storage: options.storage ?? 'junction',
            rowFilter,
            listedWhen: getListedWhen(options),
            valuesOnly: options.valuesOnly === true,
        };
    }

    /**
     * @description
     * Returns the assignment row loaded onto the entity by a ListQueryBuilder list with the
     * `loadChannelAssignment` option, if it is the row of the given Channel, or of the Store with
     * that id for an entity whose assignments are scoped to the Store.
     */
    getLoadedAssignment<T extends AnyAssignment>(
        entityType: AnyEntity,
        entity: object,
        channelId: ID,
    ): T | undefined {
        const loaded: T | undefined = (entity as any)[LOADED_CHANNEL_ASSIGNMENT_PROPERTY];
        const meta = loaded && this.getMetadata(entityType);
        return meta && idsAreEqual((loaded as any)[meta.scopeIdProperty], channelId) ? loaded : undefined;
    }

    private getBatch(ctx: RequestContext, cacheKey: string, channelId: ID): Batch {
        const byChannel = this.requestContextCache.get(ctx, cacheKey, () => new Map()) as Map<string, Batch>;
        let batch = byChannel.get(String(channelId));
        if (!batch) {
            batch = { pending: new Map(), queue: [], scheduled: false };
            byChannel.set(String(channelId), batch);
        }
        return batch;
    }

    private async flush(batch: Batch, load: (ids: string[]) => Promise<Map<string, unknown>>) {
        const queue = batch.queue;
        batch.queue = [];
        batch.scheduled = false;
        // Only reads which are still pending are shared, so a later read sees the current rows
        for (const item of queue) {
            batch.pending.delete(item.id);
        }
        try {
            const values = await load(queue.map(q => q.id));
            queue.forEach(item => item.resolve(values.get(item.id)));
        } catch (e: any) {
            queue.forEach(item => item.reject(e));
        }
    }
}

interface StoreScopedFields {
    /** The columns, including the `<name>Id` of single relations */
    columns: string[];
    singleRelations: string[];
    listRelations: string[];
}

/**
 * The find conditions of the assignment rows of the given entities, in the given Channels or Stores
 * (all of them if omitted), including the row filter of the assignment entity.
 */
function rowWhere(
    meta: Pick<ChannelAssignmentMetadata, 'entityIdProperty' | 'scopeIdProperty' | 'rowFilter'>,
    entityIds: ID | ReturnType<typeof In> | undefined,
    scopeIds?: ID | ReturnType<typeof In>,
): FindOptionsWhere<any> {
    const where: FindOptionsWhere<any> =
        entityIds === undefined ? {} : { [meta.entityIdProperty]: entityIds };
    if (scopeIds !== undefined) {
        where[meta.scopeIdProperty] = scopeIds;
    }
    for (const column of Object.keys(meta.rowFilter)) {
        where[column] = IsNull();
    }
    return where;
}

/**
 * Assignment rows are read and written for a Store (or Channel). Without its id, the query's
 * `where` would drop it, which TypeORM 0.3 ignores, and use the row of an arbitrary Store.
 */
function requireChannelId(channelId: ID | undefined): ID {
    if (channelId == null) {
        throw new InternalServerError(
            'Assignment rows are read and written for a Store (or Channel), but no id was given. Pass ' +
                'the id of a Store (or Channel), or use a RequestContext which has one.',
        );
    }
    return channelId;
}

/**
 * The values of an object's own data properties, without calling any getters.
 */
function ownDataValues(value: object): unknown[] {
    const values: unknown[] = [];
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
        if ('value' in descriptor) {
            values.push(descriptor.value);
        }
    }
    return values;
}

interface Batch {
    pending: Map<string, Promise<unknown>>;
    queue: Array<{ id: string; resolve: (v: any) => void; reject: (e: any) => void }>;
    scheduled: boolean;
}

/**
 * @description
 * Finds the channel assignment entity of `entityType` among the registered
 * {@link ChannelAssignmentEntity} declarations, if it is part of the given entity metadata.
 */
export function findChannelAssignmentEntity(
    entityMetadatas: EntityMetadata[],
    entityType: unknown,
    registry: Map<Type<any>, RegisteredAssignmentEntityOptions> = getChannelAssignmentEntities(),
): { metadata: EntityMetadata; options: RegisteredAssignmentEntityOptions } | undefined {
    for (const [target, options] of registry) {
        if (options.entity() !== entityType) {
            continue;
        }
        const metadata = entityMetadatas.find(m => m.target === target);
        if (metadata) {
            return { metadata, options };
        }
    }
}

/**
 * @description
 * Checks that every channel assignment entity matches the `channels` junction table it sits on:
 *
 * - a junction table which TypeORM does not synchronize (`JoinTable({ synchronize: false })`) must
 *   have an assignment entity on the same table with the same key columns, otherwise the table
 *   would not be created, or would be created differently (e.g. under a custom naming strategy);
 * - an assignment entity, or any other entity, on a junction table which TypeORM *does*
 *   synchronize is rejected, because every schema sync would rebuild the table from the
 *   many-to-many relation and drop the extra columns;
 * - relations declared directly on an assignment entity are rejected, because they are not
 *   copied on assign nor available to list filters. Relations in its `customFields` are supported.
 *
 * Exported for testing.
 */
export function validateChannelAssignmentMetadata(
    entityMetadatas: EntityMetadata[],
    registry: Map<Type<any>, RegisteredAssignmentEntityOptions> = getChannelAssignmentEntities(),
) {
    for (const metadata of entityMetadatas) {
        const relation = metadata.findRelationWithPropertyPath('channels');
        const junction = relation?.junctionEntityMetadata;
        if (!relation?.isOwning || !junction) {
            continue;
        }
        const assignment = findChannelAssignmentEntity(entityMetadatas, metadata.target, registry)?.metadata;
        const onSameTable = entityMetadatas.find(
            m => m.tableName === junction.tableName && m.tableType !== 'junction',
        );
        if (junction.synchronize !== false) {
            if (assignment || onSameTable) {
                throw new InternalServerError(
                    `${(assignment ?? onSameTable)?.name ?? ''} maps the "${junction.tableName}" table, so the ` +
                        `"channels" relation of ${metadata.name} must use \`@JoinTable({ synchronize: false })\`. ` +
                        'Otherwise schema sync drops its extra columns.',
                );
            }
            continue;
        }
        const expected = junction.columns.map(c => c.databaseName).sort();
        const actual = assignment?.primaryColumns.map(c => c.databaseName).sort();
        if (
            !assignment ||
            assignment.tableName !== junction.tableName ||
            JSON.stringify(expected) !== JSON.stringify(actual)
        ) {
            throw new InternalServerError(
                `The "channels" junction table "${junction.tableName}" of ${metadata.name} must be owned ` +
                    'by an assignment entity declared with @ChannelAssignmentEntity or @StoreAssignmentEntity, ' +
                    `with the primary columns ${expected.join(', ')}` +
                    (assignment ? `; found "${assignment.tableName}" with ${actual?.join(', ') ?? ''}` : ''),
            );
        }
        const keyRelations = assignment.relations.filter(r => r.joinColumns.some(c => c.isPrimary));
        const unsupported = assignment.relations.filter(
            r => !r.embeddedMetadata && !keyRelations.includes(r),
        );
        if (unsupported.length) {
            throw new InternalServerError(
                `${assignment.name} declares the relation(s) ${unsupported.map(r => `"${r.propertyName}"`).join(', ')}. ` +
                    'Relations on a channel assignment entity are only supported as custom fields.',
            );
        }
    }
}

/**
 * The `globalCatalog` of the Store, when the context is an API request's in that Store. Its Store
 * comes from the per-process Store cache when the request starts, so it is at most
 * `channelCacheTtl` old. A job's or a hand-built context may carry an older Store, so its
 * condition reads the Store's row.
 */
function knownGlobalCatalog(ctx: RequestContext | undefined, storeId: ID): StoreGlobalCatalog | undefined {
    const store = ctx?.req ? ctx.store : undefined;
    return store && idsAreEqual(store.id, storeId) ? store.globalCatalog : undefined;
}
