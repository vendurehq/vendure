import { Injectable } from '@nestjs/common';
import { AssortmentMode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { EntityMetadata, FindOptionsWhere, In, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { EntityNotFoundError, InternalServerError } from '../../../common/error/errors';
import { StoreAware } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { getStoreScopedCustomFields } from '../../../config/custom-field/custom-field-types';
import { Logger } from '../../../config/logger/vendure-logger';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import {
    getStoreIdsOf,
    restrictToStoreMembers,
    StoreCatalogCondition,
    storeCatalogCondition,
    storeCatalogConditionOrThrow,
    StoreMembershipOptions,
} from '../../../connection/scope/store-catalog-membership';
import { getStoreScope } from '../../../connection/scope/store-scope';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { Collection } from '../../../entity/collection/collection.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { getAssignmentScopeId } from '../../../entity/store-assignment/assignment-scope-id';
import type { StoreAssignment } from '../../../entity/store-assignment/store-assignment';
import {
    getListedWhen,
    getStoreAssignmentEntities,
    LOADED_STORE_ASSIGNMENT_PROPERTY,
    RegisteredAssignmentEntityOptions,
} from '../../../entity/store-assignment/store-assignment-registry';
import { StoreLink } from '../../../entity/store-link/store-link.entity';
import { Store } from '../../../entity/store/store.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { StoreAssignmentEvent } from '../../../event-bus/events/store-assignment-event';
import type { StoreListingChange } from '../../../event-bus/events/store-listing-change';

import { loadBatched, requireStoreId, rowWhere } from './assignment-rows';

/**
 * Describes how the Store assignment rows of an entity are stored.
 */
export interface StoreAssignmentMetadata {
    /** The Store assignment entity, such as `ProductStore` */
    target: Type<AnyAssignment>;
    /** The relation to the owning entity, e.g. `product` */
    entityProperty: string;
    /** The property holding the owning entity's id, e.g. `productId` */
    entityIdProperty: string;
    /** The property holding the id of the row's Store */
    scopeIdProperty: 'storeId';
    /** The entity the rows belong to, e.g. `Product` */
    entityType: Type<any>;
    /**
     * The top-level properties holding per-store data, e.g. `['enabled']`. Columns in an
     * embedded (such as `customFields`) are grouped under the embedded's property.
     */
    dataProperties: string[];
    /** Relation paths inside the data properties, e.g. `['customFields.featuredAsset']` */
    dataRelations: string[];
    /**
     * The `unique` Store-scoped custom fields, e.g. `['storeSku']`. They are unique within each
     * Store, so they are not copied to a newly assigned Store.
     */
    uniqueCustomFields: string[];
    /**
     * How the rows are stored: in a table keyed by the entity and the Store, or in a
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
    /**
     * The entity's Store-scoped custom fields, which the `customFields` of its rows hold. That
     * embedded can hold the assignment entity's own custom fields too, as a {@link Listing}'s.
     */
    customFields: StoreScopedCustomFields;
}

/**
 * The Store-scoped custom fields of an entity, as the `customFields` of its Store assignment rows
 * hold them.
 */
export interface StoreScopedCustomFields {
    /** The columns, including the `<name>Id` of single relations */
    columns: string[];
    singleRelations: string[];
    listRelations: string[];
    /** The `defaultValue` of each field which has one, keyed by field name */
    defaults: Record<string, unknown>;
}

type AnyEntity = Type<any>;

/**
 * A row of a Store assignment entity.
 */
export type AnyAssignment = StoreAssignment;

export type {
    StoreCatalogCondition,
    StoreMembershipOptions,
} from '../../../connection/scope/store-catalog-membership';

type AssignmentKeys = 'storeId' | 'store';

export { LOADED_STORE_ASSIGNMENT_PROPERTY };

/**
 * @description
 * Assigns entities to Stores and removes them, and reads and writes the per-Store data of the
 * entities which have a Store assignment entity.
 *
 * An entity is assigned to Stores in one of two ways, and `assignToStores()` and
 * `removeFromStores()` handle both:
 *
 * - A {@link StoreAware} entity has a many-to-many `stores` relation to Store.
 * - An entity with a Store assignment entity, declared with {@link StoreAssignmentEntity}, has one
 *   row per (entity, Store), which holds the data which belongs to the entity in that Store, such
 *   as `ProductStore.enabled`. See {@link StoreAssignment}. Product, Collection, StockLocation
 *   and ProductVariant (through its {@link Listing}) are assigned this way.
 *
 * A {@link StoreRecord} belongs to one Store and is not assigned. Assigning a Product,
 * ProductVariant or Collection here writes its row only: `StoreListingService` also checks slugs,
 * assigns the variants, sets prices and publishes the listing events. These methods do not check
 * permissions: the API's permission guards check the users.
 *
 * Reads of single rows made in the same tick are batched into one query per entity type and
 * Store, so GraphQL field resolvers can read per-store data without N+1 queries. Results are
 * not cached, so a read always sees the current rows.
 *
 * The values of Store-scoped custom fields, which the rows hold too, are read and written by the
 * {@link StoreCustomFieldService}.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class StoreAssignmentService {
    private readonly metadataCache = new Map<AnyEntity, StoreAssignmentMetadata | null>();

    constructor(
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
        private configService: ConfigService,
        private eventBus: EventBus,
    ) {}

    /**
     * @description
     * Returns how the Store assignment rows of the given entity type are stored, or `undefined` if
     * the entity has no Store assignment entity.
     */
    getMetadata(entityType: AnyEntity): StoreAssignmentMetadata | undefined {
        if (!this.metadataCache.has(entityType)) {
            this.metadataCache.set(entityType, this.resolveMetadata(entityType) ?? null);
        }
        return this.metadataCache.get(entityType) ?? undefined;
    }

    /**
     * @description
     * Returns the assignment row of the entity in the given Store (defaults to the active
     * Store), or `undefined` if the entity is not assigned to that Store. Calls made in the
     * same tick are batched into one query.
     *
     * If an entity is passed which was loaded by a ListQueryBuilder list with the
     * `loadStoreAssignment` option, scoped to the same Store, the row loaded with it is
     * returned without a query.
     */
    getAssignment<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityOrId: ID | { id: ID },
        // The context's Store by default. A context without one, such as a global one with
        // several Stores, has no row.
        storeId: ID | undefined = getAssignmentScopeId(ctx),
    ): Promise<T | undefined> {
        if (storeId == null) {
            return Promise.resolve(undefined);
        }
        if (typeof entityOrId === 'object') {
            const loaded = this.getLoadedAssignment<T>(entityType, entityOrId, storeId);
            if (loaded) {
                return Promise.resolve(loaded);
            }
        }
        const entityId = typeof entityOrId === 'object' ? entityOrId.id : entityOrId;
        return loadBatched(
            ctx,
            this.requestContextCache,
            `StoreAssignmentService.${entityType.name}`,
            storeId,
            entityId,
            ids => this.getAssignments<T>(ctx, entityType, ids, storeId),
        );
    }

    /**
     * @description
     * Returns the assignment rows of the given entities in one Store, keyed by entity id.
     */
    async getAssignments<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        // The context's Store by default. A context without one, such as a global one with
        // several Stores, has no rows.
        storeId: ID | undefined = getAssignmentScopeId(ctx),
    ): Promise<Map<string, T>> {
        const meta = this.getMetadataOrThrow(entityType);
        if (!entityIds.length || storeId == null) {
            return new Map();
        }
        requireStoreId(storeId);
        const rows = await this.connection.getRepository(ctx, meta.target).find({
            where: rowWhere(meta, In(entityIds), storeId),
        });
        return new Map(rows.map((row: any) => [String(row[meta.entityIdProperty]), row as T]));
    }

    /**
     * @description
     * Returns the ids of the given entities which the Store lists. A Product, ProductVariant or
     * Collection is listed when it is a member of the Store and its row there, if it has one, lists
     * it: see {@link StoreAssignmentService.storeCatalogCondition}. Any other entity is listed when
     * it has a row in the Store. Pass another `condition` for the ids which meet it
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
     *   the Store's `globalCatalog` is `ALL_EXCEPT`. A ProductVariant has no owner of its own: its Product's
     *   owner decides, and its row is the shop's {@link Listing}. The Admin API lists and finds the
     *   members of a Store.
     * - A member is listed unless its row in the Store takes it off sale: `enabled: false` for a
     *   Product or Collection, a Listing that is not `LISTED` for a ProductVariant. The Shop API
     *   also requires the entity's own `enabled` flag, where it has one.
     *
     * When `ctx` is an API request's context in the Store, the condition takes the Store's
     * `globalCatalog` from `ctx.store` rather than reading the Store's row, which gives a simpler
     * plan for an `ONLY` Store. That value can be up to `storeCacheTtl` old on another
     * instance after the Store changes. A context without a request, such as a job's or
     * `RequestContext.empty()`, always reads the row: use one where the condition must see a
     * change made earlier in the same request.
     *
     * @since 4.0.0
     */
    storeCatalogCondition(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        entityType: AnyEntity,
        alias: string,
        storeId: ID,
        condition: StoreCatalogCondition,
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
     * Reads how the Store lists each of the given entities now (see
     * {@link StoreAssignmentService.getStoreListingStatuses}), and returns a function which reads it
     * again after a change. That resolves to a function which gives an entity's
     * {@link StoreListingChange} by its id.
     * ProductStoreEvent and CollectionStoreEvent report these changes.
     *
     * @example
     * ```ts
     * const listingChanges = await storeAssignmentService.trackStoreListing(ctx, Product, ids, store.id);
     * // ...assign or remove the Products...
     * const changeOf = await listingChanges();
     * changeOf(product.id); // { before: 'LISTED', after: 'PAUSED' }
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
        const before = await this.getStoreListingStatuses(ctx, entityType, entityIds, storeId);
        return async () => {
            const after = await this.getStoreListingStatuses(ctx, entityType, entityIds, storeId);
            const statusOf = (statuses: Map<string, StoreListingStatus>, entityId: ID) =>
                statuses.get(String(entityId)) ?? StoreListingStatus.NOT_LISTED;
            return entityId => ({ before: statusOf(before, entityId), after: statusOf(after, entityId) });
        };
    }

    /**
     * @description
     * Returns the value of the column which says whether each of the given entities is listed in
     * the Store (see {@link StoreAssignmentService.getMetadata}), keyed by entity id: a
     * ProductVariant's {@link Listing} status, or a Product's `enabled`. An entity which the Store
     * lists without a row has the listed value, such as `LISTED`. An entity which is not a member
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
     * Returns how the Store lists each of the given Products, ProductVariants or Collections, keyed
     * by entity id: `LISTED` if it is a member and its row there, if it has one, lists it,
     * `PAUSED` if its row takes it off sale, and `NOT_LISTED` if it is not a member.
     *
     * @since 4.0.0
     */
    async getStoreListingStatuses(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeId: ID,
    ): Promise<Map<string, StoreListingStatus>> {
        const { listed } = this.getMetadataOrThrow(entityType).listedWhen;
        const values = await this.getListedValuesInStore(ctx, entityType, entityIds, storeId);
        return new Map(
            entityIds.map(id => {
                const value = values.get(String(id));
                return [String(id), storeListingStatusOf(value, listed)];
            }),
        );
    }

    /**
     * @description
     * Like {@link StoreAssignmentService.trackStoreListing}, but gives the value of the column
     * which says whether each entity is listed, from
     * {@link StoreAssignmentService.getListedValuesInStore}: `null` for an entity which is not a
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
     * Limits the query to the entities at `alias` which are in the Store: for a Product,
     * ProductVariant or Collection, the members of the Store (see
     * {@link StoreAssignmentService.storeCatalogCondition}); for any other entity with a Store
     * assignment entity, those assigned to the Store.
     *
     * @since 4.0.0
     */
    restrictToStoreMembers(
        qb: SelectQueryBuilder<any>,
        entityType: AnyEntity,
        alias: string,
        storeId: ID,
    ): void {
        restrictToStoreMembers(qb, entityType, alias, storeId);
    }

    /**
     * @description
     * Like {@link StoreAssignmentService.storeCatalogCondition}, but throws for an entity other
     * than a Product, ProductVariant or Collection.
     *
     * @since 4.0.0
     */
    storeCatalogConditionOrThrow(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        entityType: AnyEntity,
        alias: string,
        storeId: ID,
        condition: StoreCatalogCondition,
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
     * (see {@link StoreAssignmentService.storeCatalogCondition}), keyed by entity id, in one query.
     * Limited to the given Stores, if any. A Seller's `LISTED` Listing makes a ProductVariant and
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
     * Returns the ids of the given Stores of which each of the given Products or Collections is a
     * member even without a row there, keyed by entity id: its owner Store, and every Store whose
     * `globalCatalog` is `ALL_EXCEPT` if it is global. Deleting its row there would not take it out of the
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
     * row with `enabled: false` (see `removeFromStores()`). Disabling a Product in the Store writes
     * the same row, so this also undoes an earlier disabling of it in the Store.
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

    /**
     * Writes the `defaultValue` of each Store-scoped custom field column to the entity's rows in
     * the given Stores, which MySQL and MariaDB cannot give a list field as a column default.
     */
    private async writeStoreScopedDefaults(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        storeIds: ID[],
    ) {
        const meta = this.getMetadataOrThrow(entityType);
        const { columns, defaults } = meta.customFields;
        const columnDefaults = Object.entries(defaults).filter(([name]) => columns.includes(name));
        if (!storeIds.length || !columnDefaults.length) {
            return;
        }
        // The Store-scoped custom fields are an embedded column of the assignment entity
        const values: Record<string, unknown> = { customFields: Object.fromEntries(columnDefaults) };
        await this.connection
            .getRepository(ctx, meta.target)
            .update(rowWhere(meta, entityId, In(storeIds)), values);
    }

    /**
     * @description
     * The ids of the given entities which the Store reads even without a row there: for an entity
     * whose rows only hold values (see `RegisteredAssignmentEntityOptions.valuesOnly`), those which
     * the Store reads by their owner; for any other, its implicit members (see
     * {@link StoreAssignmentService.getStoreIdsWithImplicitMembership}).
     *
     * @internal
     */
    async getIdsReadWithoutRow(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeId: ID,
    ): Promise<string[]> {
        if (this.getMetadataOrThrow(entityType).valuesOnly) {
            return (await this.getIdsReadByOwnerInStore(ctx, entityType, entityIds, storeId)).map(String);
        }
        const implicit = await this.getStoreIdsWithImplicitMembership(ctx, entityType, entityIds, [storeId]);
        return [...implicit].filter(([, storeIds]) => storeIds.length).map(([id]) => id);
    }

    /**
     * @description
     * Inserts the entity's row in the Store, to write Store-scoped custom field values to, when the
     * Store reads the entity without a row there. The row starts with the values a Store without a
     * row reads. Returns `false` if the entity is not in the Store, so no row was inserted. The
     * caller has checked that the entity has no row there.
     *
     * @internal
     */
    async insertRowToHoldValues(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        storeId: ID,
    ): Promise<boolean> {
        if (this.getMetadataOrThrow(entityType).valuesOnly) {
            // A Store which reads the entity holds its values: they start as the defaults
            if (!(await this.getIdsReadWithoutRow(ctx, entityType, [entityId], storeId)).length) {
                return false;
            }
            await this.insertRows(ctx, entityType, entityId, [storeId]);
            await this.writeStoreScopedDefaults(ctx, entityType, entityId, [storeId]);
        } else {
            await this.insertMissingRowsOfImplicitMembers(ctx, entityType, [entityId], [storeId]);
        }
        return true;
    }

    /**
     * @description
     * Adds the given Store, by default the Store of the context, to the `stores` of a new
     * {@link StoreAware} entity. It does not save the entity: the assignment is written when the
     * entity is saved, and the entity's created event reports it, so no {@link StoreAssignmentEvent}
     * is published.
     *
     * It adds no default Store, since there is none. In a global context without a Store, pass the
     * Store.
     */
    assignToStore<T extends StoreAware & VendureEntity>(
        ctx: RequestContext,
        entity: T,
        storeId: ID = ctx.storeId,
    ): T {
        const stores = entity.stores ?? [];
        if (!stores.some(store => idsAreEqual(store.id, storeId))) {
            entity.stores = [...stores, { id: storeId } as Store];
        }
        return entity;
    }

    /**
     * @description
     * Assigns the entity to the given Stores and saves the assignment. Stores the entity is already
     * assigned to are left as they are. It publishes a {@link StoreAssignmentEvent} with the Stores
     * whose assignment changed. Throws an {@link EntityNotFoundError} if the entity or one of the
     * Stores does not exist.
     *
     * - A {@link StoreAware} entity is added to the `stores` of each Store. `assignmentData` is not
     *   accepted.
     * - An entity with a Store assignment entity, such as a StockLocation, gets a row in each Store.
     *   A new row starts with a copy of the data of an existing one: the active Store's if the entity
     *   has a row there, otherwise any. If `assignmentData` is given, it is then applied to the
     *   entity's rows in all the given Stores, new or existing. `assignmentData` may only contain
     *   per-Store data properties, and is validated before anything is written.
     *
     * Throws for a Product, ProductVariant or Collection, whose listing in a Store also takes its
     * variants, prices and slug with it: use the {@link StoreListingService}. Also throws for a
     * {@link StoreRecord}, which belongs to one Store, for a root which is linked to Stores with a
     * {@link StoreLink}, such as a Customer, and for an entity which is not assigned to Stores.
     *
     * @since 4.0.0
     */
    async assignToStores<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
        assignmentData?: Record<string, unknown>,
    ): Promise<T> {
        assertNotListedInCatalog(entityType);
        const kind = this.getAssignmentKind(entityType);
        if (kind === 'relation' && assignmentData && Object.keys(assignmentData).length) {
            throw new InternalServerError(
                `${entityType.name} is StoreAware, so it has no per-Store data to assign`,
            );
        }
        const ids = unique(storeIds);
        await this.assertStoresExist(ctx, ids);
        return kind === 'relation'
            ? this.addToStoresRelation(ctx, entityType, entityId, ids)
            : this.assignRowsToStores(ctx, entityType, entityId, ids, assignmentData);
    }

    /**
     * @description
     * Removes the entity from the given Stores and saves the change. Stores the entity is not
     * assigned to are ignored. It publishes a {@link StoreAssignmentEvent} as `assignToStores()`
     * does, and returns `undefined` if nothing was removed. Throws an {@link EntityNotFoundError} if
     * the entity does not exist.
     *
     * - A {@link StoreAware} entity is removed from the `stores` of each Store.
     * - An entity with a Store assignment entity loses its row in each Store.
     *
     * Throws for the same entities as `assignToStores()`.
     *
     * @since 4.0.0
     */
    async removeFromStores<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
    ): Promise<T | undefined> {
        assertNotListedInCatalog(entityType);
        const kind = this.getAssignmentKind(entityType);
        const ids = unique(storeIds);
        const entity = await this.connection.getEntityOrThrow(ctx, entityType, entityId, {
            loadEagerRelations: false,
            relationLoadStrategy: 'query',
        });
        return kind === 'relation'
            ? this.removeFromStoresRelation(ctx, entity, entityType, ids)
            : this.deleteAssignmentRows(ctx, entity, entityType, ids);
    }

    /**
     * @description
     * Writes the entity's Store assignment rows in the Stores where it has none, copying the data of
     * an existing row, then applies `assignmentData`, as `assignToStores()` does. It does not check
     * that the Stores exist, and accepts a Product, ProductVariant or Collection: the
     * {@link StoreListingService} and the catalog services call it for the row, and write the rest
     * of the listing themselves.
     *
     * @internal
     */
    async assignRowsToStores<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
        assignmentData?: Record<string, unknown>,
    ): Promise<T> {
        const hasAssignmentData = !!assignmentData && Object.keys(assignmentData).length > 0;
        if (hasAssignmentData) {
            // Validated before any write, so invalid data never leaves a partial assignment
            this.assertWritable(entityType, assignmentData);
        }
        const entity = await this.connection.getEntityOrThrow(ctx, entityType, entityId, {
            loadEagerRelations: false,
            relationLoadStrategy: 'query',
        });
        const ids = unique(storeIds);
        const assignedStoreIds = await this.getScopeIdsOfRows(ctx, entityType, entityId);
        const newStoreIds = ids.filter(id => !assignedStoreIds.some(assigned => idsAreEqual(assigned, id)));
        if (newStoreIds.length) {
            await this.insertRows(ctx, entityType, entityId, newStoreIds);
            const sourceStoreId = assignedStoreIds.some(id => idsAreEqual(id, ctx.store?.id))
                ? ctx.store?.id
                : assignedStoreIds[0];
            if (sourceStoreId != null) {
                await this.copyAssignment(ctx, entityType, entityId, sourceStoreId, newStoreIds);
            }
        }
        if (hasAssignmentData) {
            await this.update(ctx, entityType, [entityId], ids, assignmentData);
        }
        if (newStoreIds.length) {
            await this.publishAssignmentEvent(ctx, entity, entityType, newStoreIds, 'assigned');
        }
        return entity;
    }

    /**
     * @description
     * Deletes the entity's Store assignment rows in the given Stores, as `removeFromStores()` does. A
     * Product, Collection or ProductVariant stays in a Store which lists it without a row, such as a
     * Store with `globalCatalog: ALL_EXCEPT`, so removing it there writes a row which takes it off sale
     * (`enabled: false`, or a `PAUSED` Listing) instead. Returns `undefined` if the entity does not
     * exist or nothing was removed.
     *
     * @internal
     */
    async removeRowsFromStores<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
    ): Promise<T | undefined> {
        const entity = await this.connection.getRepository(ctx, entityType).findOne({
            loadEagerRelations: false,
            relationLoadStrategy: 'query',
            where: { id: entityId } as FindOptionsWhere<T>,
        });
        if (!entity) {
            return;
        }
        return this.deleteAssignmentRows(ctx, entity, entityType, unique(storeIds));
    }

    /**
     * How the entity is assigned to Stores: by its `stores` relation, or by the rows of its Store
     * assignment entity. Throws for any other entity.
     */
    private getAssignmentKind(entityType: Type<any>): 'relation' | 'rows' {
        const scope = getStoreScope(this.connection.rawConnection.getMetadata(entityType));
        if (scope === 'storeAware') {
            return 'relation';
        }
        const meta = this.getMetadata(entityType);
        if (meta?.target.prototype instanceof StoreLink) {
            // A link also checks that the Store is in the root's pool
            throw new InternalServerError(
                `${entityType.name} is linked to Stores, not assigned: use the StoreLinkService`,
            );
        }
        if (meta && !meta.valuesOnly) {
            return 'rows';
        }
        if (scope === 'storeRecord') {
            throw new InternalServerError(
                `${entityType.name} is a StoreRecord, which belongs to one Store and is not assigned to Stores`,
            );
        }
        throw new InternalServerError(
            meta
                ? `${entityType.name} is in the Stores which read its owner, and is not assigned to Stores`
                : `${entityType.name} is neither StoreAware nor declared with a Store assignment entity`,
        );
    }

    private async addToStoresRelation<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
    ): Promise<T> {
        const entity = await this.connection.getEntityOrThrow(ctx, entityType, entityId, {
            loadEagerRelations: false,
        });
        const assignedIds = await this.getStoreIdsOfRelation(ctx, entityType, entityId);
        const newIds = storeIds.filter(id => !assignedIds.some(assigned => idsAreEqual(assigned, id)));
        if (!newIds.length) {
            return entity;
        }
        await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('stores')
            .of(entityId)
            .add(newIds);
        await this.eventBus.publish(new StoreAssignmentEvent(ctx, entity, entityType, newIds, 'assigned'));
        return entity;
    }

    private async removeFromStoresRelation<T extends VendureEntity>(
        ctx: RequestContext,
        entity: T,
        entityType: Type<T>,
        storeIds: ID[],
    ): Promise<T | undefined> {
        const assignedIds = await this.getStoreIdsOfRelation(ctx, entityType, entity.id);
        const removedIds = assignedIds.filter(assigned => storeIds.some(id => idsAreEqual(assigned, id)));
        if (!removedIds.length) {
            return;
        }
        await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('stores')
            .of(entity.id)
            .remove(removedIds);
        await this.eventBus.publish(new StoreAssignmentEvent(ctx, entity, entityType, removedIds, 'removed'));
        return entity;
    }

    private async getStoreIdsOfRelation(
        ctx: RequestContext,
        entityType: Type<any>,
        entityId: ID,
    ): Promise<ID[]> {
        const stores = await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('stores')
            .of(entityId)
            .loadMany<Store>();
        return stores.map(store => store.id);
    }

    private async assertStoresExist(ctx: RequestContext, storeIds: ID[]) {
        const found = await this.connection.getRepository(ctx, Store).find({
            where: { id: In(storeIds) },
            select: { id: true },
        });
        const missing = storeIds.find(id => !found.some(store => idsAreEqual(store.id, id)));
        if (missing != null) {
            throw new EntityNotFoundError('Store', missing);
        }
    }

    /**
     * Deletes the entity's rows in the Stores, or takes it off sale with its row in a Store which
     * lists it without one.
     */
    private async deleteAssignmentRows<T extends VendureEntity>(
        ctx: RequestContext,
        entity: T,
        entityType: Type<T>,
        storeIds: ID[],
    ): Promise<T | undefined> {
        const entityId = entity.id;
        const meta = this.getMetadataOrThrow(entityType);
        const assignedStoreIds = await this.getScopeIdsOfRows(ctx, entityType, entityId);
        const implicitStoreIds =
            (await this.getStoreIdsWithImplicitMembership(ctx, entityType, [entityId], storeIds)).get(
                String(entityId),
            ) ?? [];
        if (implicitStoreIds.length) {
            const { property, offSale } = meta.listedWhen;
            // Inserts the row first where there is none
            await this.update(ctx, entityType, [entityId], implicitStoreIds, { [property]: offSale });
        }
        const removedStoreIds = storeIds.filter(
            id =>
                assignedStoreIds.some(assigned => idsAreEqual(assigned, id)) &&
                !implicitStoreIds.some(storeId => idsAreEqual(storeId, id)),
        );
        if (!removedStoreIds.length) {
            return implicitStoreIds.length ? entity : undefined;
        }
        await this.deleteRows(ctx, entityType, entityId, removedStoreIds);
        await this.publishAssignmentEvent(ctx, entity, entityType, removedStoreIds, 'removed');
        return entity;
    }

    private async publishAssignmentEvent<T extends VendureEntity>(
        ctx: RequestContext,
        entity: T,
        entityType: Type<T>,
        storeIds: ID[],
        type: 'assigned' | 'removed',
    ) {
        if (getStoreScope(this.connection.rawConnection.getMetadata(entityType)) === 'storeAssignment') {
            await this.eventBus.publish(new StoreAssignmentEvent(ctx, entity, entityType, storeIds, type));
        }
    }

    /**
     * @description
     * Returns the ids of the Stores in which the entity has an assignment row.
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

    /**
     * @description
     * Returns whether any entity matching `entityWhere` has an assignment row in the given Store,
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
     * Inserts the assignment rows of the entity in the given Stores, with the column defaults. A row
     * which exists already is left as it is. It does not publish any event: `assignToStores()`
     * assigns an entity and publishes the event.
     *
     * @internal
     */
    async insertRows(ctx: RequestContext, entityType: AnyEntity, entityId: ID, scopeIds: ID[]) {
        if (!scopeIds.length) {
            return;
        }
        const meta = this.getMetadataOrThrow(entityType);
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
     * Deletes the assignment rows of the entity in the given Stores. It does not publish any event:
     * `removeFromStores()` removes an entity and publishes the event.
     *
     * @internal
     */
    async deleteRows(ctx: RequestContext, entityType: AnyEntity, entityId: ID, scopeIds: ID[]) {
        if (!scopeIds.length) {
            return;
        }
        const meta = this.getMetadataOrThrow(entityType);
        await this.connection.getRepository(ctx, meta.target).delete(rowWhere(meta, entityId, In(scopeIds)));
    }

    /**
     * @description
     * Returns the assignment rows of the given entities in every Store they are assigned to,
     * keyed by entity id and then Store id. Used e.g. by search indexers.
     */
    async getAssignmentsByStore<T extends AnyAssignment>(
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
            const byStore = result.get(key) ?? new Map<string, T>();
            byStore.set(String(row[meta.scopeIdProperty]), row);
            result.set(key, byStore);
        }
        return result;
    }

    /**
     * @description
     * Updates the data columns of existing assignment rows. Never assigns an entity to a Store.
     * Throws if `values` contains anything but per-store data properties (see
     * {@link assertWritable}).
     */
    async update<T extends AnyAssignment>(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityIds: ID[],
        storeIds: ID[],
        values: Partial<Omit<T, AssignmentKeys>>,
    ): Promise<void> {
        const meta = this.assertWritable(entityType, values);
        if (!entityIds.length || !storeIds.length || !Object.keys(values).length) {
            return;
        }
        // A Product, ProductVariant or Collection can be in a Store without a row there
        await this.insertMissingRowsOfImplicitMembers(ctx, entityType, entityIds, storeIds);
        await this.connection
            .getRepository(ctx, meta.target)
            .update(rowWhere(meta, In(entityIds), In(storeIds)), values);
    }

    /**
     * @description
     * Throws unless every key of `values` is a per-Store data property of the entity's assignment
     * entity. The key columns (entity id, Store id) define the assignment itself and are changed
     * with `assignToStores()` and `removeFromStores()`.
     */
    assertWritable(entityType: AnyEntity, values: object): StoreAssignmentMetadata {
        const meta = this.getMetadataOrThrow(entityType);
        const invalid = Object.keys(values).filter(key => !meta.dataProperties.includes(key));
        if (invalid.length) {
            throw new InternalServerError(
                `Cannot write ${invalid.map(k => `"${k}"`).join(', ')} on ${meta.target.name}. ` +
                    `Writable per-Store properties: ${meta.dataProperties.map(k => `"${k}"`).join(', ') || 'none'}`,
            );
        }
        return meta;
    }

    /**
     * @description
     * Copies the data columns of the entity's assignment row in `fromStoreId` to its rows in
     * `toStoreIds`. Called by `assignToStores()` so that an entity newly assigned to a Store starts
     * with the data it has in a Store it was already assigned to.
     *
     * `unique` Store-scoped custom fields are not copied: the value may already be used by another
     * entity in the target Store, so the target row keeps its own value (the column default).
     */
    async copyAssignment(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        fromStoreId: ID,
        toStoreIds: ID[],
    ): Promise<void> {
        const meta = this.getMetadata(entityType);
        const targetStoreIds = toStoreIds.filter(id => String(id) !== String(fromStoreId));
        if (!meta || !meta.dataProperties.length || !targetStoreIds.length) {
            return;
        }
        const repo = this.connection.getRepository(ctx, meta.target);
        const where = (storeId: ID | ReturnType<typeof In>) => rowWhere(meta, entityId, storeId);
        const source = await repo.findOne({
            where: where(fromStoreId),
            relations: findOptionsArrayToObject(meta.dataRelations),
        });
        if (!source) {
            Logger.debug(
                `${entityType.name} ${String(entityId)} has no assignment in Store ${String(fromStoreId)} to copy from`,
            );
            return;
        }
        const targets = await repo.find({
            where: where(In(targetStoreIds)),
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
     * The ids of the given entities, whose rows only hold values (`valuesOnly`), which the Store
     * reads by owner (see `restrictToStoreMembers()`).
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
        restrictToStoreMembers(qb, type, 'readable', storeId);
        // Raw rows: loading the entities would load their Store-scoped values, which call this again
        const rows: Array<{ readableId: ID }> = await qb.getRawMany();
        return rows.map(row => row.readableId);
    }

    /**
     * @description
     * Like {@link StoreAssignmentService.getMetadata}, looked up by entity name, e.g. `'Product'`.
     */
    getMetadataByEntityName(entityName: string): StoreAssignmentMetadata | undefined {
        const dataSource = this.connection.rawConnection;
        return dataSource.hasMetadata(entityName)
            ? this.getMetadata(dataSource.getMetadata(entityName).target as AnyEntity)
            : undefined;
    }

    /**
     * @description
     * Like {@link StoreAssignmentService.getMetadata}, but throws if the entity has no store
     * assignment entity.
     */
    getMetadataOrThrow(entityType: AnyEntity): StoreAssignmentMetadata {
        const meta = this.getMetadata(entityType);
        if (!meta) {
            throw new InternalServerError(`${entityType.name} has no Store assignment entity`);
        }
        return meta;
    }

    private resolveMetadata(entityType: AnyEntity): StoreAssignmentMetadata | undefined {
        const found = findStoreAssignmentEntity(this.connection.rawConnection.entityMetadatas, entityType);
        if (!found) {
            return;
        }
        const { metadata: assignment, options } = found;
        const entityIdProperty = `${options.entityProperty}Id`;
        const scopeIdProperty = 'storeId';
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
            customFields: this.resolveStoreScopedCustomFields(assignment, entityType),
        };
    }

    private resolveStoreScopedCustomFields(
        assignment: EntityMetadata,
        entityType: AnyEntity,
    ): StoreScopedCustomFields {
        const storeScoped = getStoreScopedCustomFields(this.configService.customFields, entityType.name);
        const defaults = Object.fromEntries(
            storeScoped
                .filter(field => field.defaultValue !== undefined)
                .map(field => [field.name, field.defaultValue]),
        );
        const embedded = assignment.embeddeds.find(e => e.propertyName === 'customFields');
        if (!embedded) {
            return { columns: [], singleRelations: [], listRelations: [], defaults };
        }
        const names = new Set(storeScoped.flatMap(f => [f.name, `${f.name}Id`]));
        const relations = embedded.relations.filter(r => names.has(r.propertyName));
        return {
            columns: embedded.columns.map(c => c.propertyName).filter(name => names.has(name)),
            singleRelations: relations.filter(r => !r.isManyToMany).map(r => r.propertyName),
            listRelations: relations.filter(r => r.isManyToMany).map(r => r.propertyName),
            defaults,
        };
    }

    /**
     * @description
     * Returns the assignment row loaded onto the entity by a ListQueryBuilder list with the
     * `loadStoreAssignment` option, if it is the row of the given Store, or of the Store with
     * that id for an entity whose assignments are scoped to the Store.
     */
    getLoadedAssignment<T extends AnyAssignment>(
        entityType: AnyEntity,
        entity: object,
        storeId: ID,
    ): T | undefined {
        const loaded: T | undefined = (entity as any)[LOADED_STORE_ASSIGNMENT_PROPERTY];
        const meta = loaded && this.getMetadata(entityType);
        return meta && idsAreEqual((loaded as any)[meta.scopeIdProperty], storeId) ? loaded : undefined;
    }
}

/**
 * @description
 * Finds the Store assignment entity of `entityType` among the registered
 * {@link StoreAssignmentEntity} declarations, if it is part of the given entity metadata.
 */
export function findStoreAssignmentEntity(
    entityMetadatas: EntityMetadata[],
    entityType: unknown,
    registry: Map<Type<any>, RegisteredAssignmentEntityOptions> = getStoreAssignmentEntities(),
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
 * The `globalCatalog` of the Store, when the context is an API request's in that Store. Its Store
 * comes from the per-process Store cache when the request starts, so it is at most
 * `storeCacheTtl` old. A job's or a hand-built context may carry an older Store, so its
 * condition reads the Store's row.
 */
function knownGlobalCatalog(ctx: RequestContext, storeId: ID): AssortmentMode | undefined {
    const store = ctx.req ? ctx.store : undefined;
    return store && idsAreEqual(store.id, storeId) ? store.globalCatalog : undefined;
}

/**
 * A Product, ProductVariant or Collection is listed in a Store's catalog, and its listing also
 * assigns its variants, sets its prices and checks its slug. Only the {@link StoreListingService}
 * and the catalog services write it, with `assignRowsToStores()` and `removeRowsFromStores()` for
 * the row. An entity which the StoreListingService lists belongs in this list.
 */
function assertNotListedInCatalog(entityType: Type<any>) {
    if (
        [Product, ProductVariant, Collection].some(
            type => entityType === type || entityType.prototype instanceof type,
        )
    ) {
        throw new InternalServerError(
            `${entityType.name} is listed in a Store's catalog, not assigned to it: use the StoreListingService`,
        );
    }
}

/**
 * @description
 * The {@link StoreListingStatus} of an entity from the value of the column which lists it in the
 * Store (see `StoreAssignmentService.getListedValuesInStore()`): `undefined` if it is not a
 * member of the Store.
 */
export function storeListingStatusOf(value: unknown, listed: unknown): StoreListingStatus {
    if (value === undefined) {
        return StoreListingStatus.NOT_LISTED;
    }
    return value === listed ? StoreListingStatus.LISTED : StoreListingStatus.PAUSED;
}
