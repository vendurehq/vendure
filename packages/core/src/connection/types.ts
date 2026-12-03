import { ID } from '@vendure/common/lib/shared-types';
import { FindManyOptions, FindOneOptions, FindOptionsRelations, FindOptionsSelect } from 'typeorm';

/**
 * @description
 * The relations to join when finding an entity. Accepts either the TypeORM object form,
 * or an array of dot-separated relation paths as produced by {@link RelationPaths}.
 *
 * @docsCategory data-access
 * @since 3.8.0
 */
export type FindOptionsRelationsInput<T> = FindOptionsRelations<T> | string[];

/**
 * @description
 * The columns to select when finding an entity. Accepts either the TypeORM object form,
 * or an array of column names.
 *
 * @docsCategory data-access
 * @since 3.8.0
 */
export type FindOptionsSelectInput<T> = FindOptionsSelect<T> | string[];

/**
 * @description
 * The TypeORM `FindOneOptions`, with `relations` and `select` also accepting an array of
 * paths.
 *
 * @docsCategory data-access
 * @since 3.8.0
 */
export interface VendureFindOneOptions<T = any> extends Omit<FindOneOptions<T>, 'relations' | 'select'> {
    relations?: FindOptionsRelationsInput<T>;
    select?: FindOptionsSelectInput<T>;
}

/**
 * @description
 * The TypeORM `FindManyOptions`, with `relations` and `select` also accepting an array of
 * paths.
 *
 * @docsCategory data-access
 * @since 3.8.0
 */
export interface VendureFindManyOptions<T = any> extends Omit<FindManyOptions<T>, 'relations' | 'select'> {
    relations?: FindOptionsRelationsInput<T>;
    select?: FindOptionsSelectInput<T>;
}

/**
 * @description
 * Options used by the {@link TransactionalConnection} `getEntityOrThrow` method.
 *
 * @docsCategory data-access
 */
export interface GetEntityOrThrowOptions<T = any> extends VendureFindOneOptions<T> {
    /**
     * @description
     * An optional channelId to limit results to entities assigned to the given Channel. Should
     * only be used when getting entities that implement the {@link ChannelAware} interface.
     *
     * Deprecated: use `storeId` for an entity which is assigned to Stores.
     */
    channelId?: ID;
    /**
     * @description
     * Limits the result to an entity in the given Store, as
     * {@link TransactionalConnection}`.findOneInStore()` does. Only use it with {@link StoreAware}
     * entities and {@link StoreRecord}s, and not together with `channelId` or `owners`.
     *
     * @since 4.0.0
     */
    storeId?: ID;
    /**
     * @description
     * Limits the result to an {@link Owned} entity with one of the given owners, as
     * {@link TransactionalConnection}`.findOneOwnedBy()` does. An empty array finds nothing, so
     * the entity is reported as not found. Only use it with entities declared with
     * {@link OwnerColumns}, and not together with `channelId` or `storeId`.
     *
     * Owner scoping is opt-in for each call: the owners are not derived from the active
     * RequestContext here. Deriving them from the scope of the active user's role belongs with
     * the permission checks, not with this data-access method.
     *
     * @since 4.0.0
     */
    owners?: readonly EntityOwner[];
    /**
     * @description
     * If set to a positive integer, it will retry getting the entity in case it is initially not
     * found.
     *
     * @since 1.1.0
     * @default 0
     */
    retries?: number;
    /**
     * @description
     * Specifies the delay in ms to wait between retries.
     *
     * @since 1.1.0
     * @default 25
     */
    retryDelay?: number;
    /**
     * @description
     * If set to `true`, soft-deleted entities will be returned. Otherwise they will
     * throw as if they did not exist.
     *
     * @since 1.3.0
     * @default false
     */
    includeSoftDeleted?: boolean;
}

/**
 * @description
 * An owner of an {@link Owned} entity, used to limit queries to entities with given owners:
 * entities owned globally (both owner columns null), by a Store, or by a Seller.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export type EntityOwner =
    | { kind: 'global' }
    | { kind: 'store'; storeId: ID }
    | { kind: 'seller'; sellerId: ID };
