import { ID, Type } from '@vendure/common/lib/shared-types';

// Kept free of entity imports, so that code which only needs the registry (e.g. DataSource
// initialization) doesn't load the entity graph.

export interface ChannelAssignmentEntityOptions {
    /**
     * The ChannelAware entity which is assigned to Channels.
     */
    entity: () => Type<any>;
    /**
     * The property name of the relation to the entity. The id column is this name + `Id`,
     * e.g. `product` → `productId`, matching the junction table's column under the default
     * naming strategy.
     */
    entityProperty: string;
    /**
     * The junction table of the entity's `channels` relation.
     */
    tableName: string;
    /**
     * The `ON UPDATE` action of the junction table's foreign key to `channel`. TypeORM derives it
     * from the inverse relation's options, so it differs between entities.
     *
     * @default 'NO ACTION'
     */
    channelOnUpdate?: 'CASCADE' | 'NO ACTION';
}

/**
 * What the rows of an assignment entity are keyed by: a Channel (`channelId`, declared with
 * `@ChannelAssignmentEntity()`) or a Store (`storeId`, declared with `@StoreAssignmentEntity()`).
 */
export type AssignmentScope = 'channel' | 'store';

/**
 * The options of a registered assignment entity: those it was declared with, and its scope.
 */
export interface RegisteredAssignmentEntityOptions extends Omit<ChannelAssignmentEntityOptions, 'tableName'> {
    /**
     * The junction table of the entity's `channels` relation. Not used with `storage: 'entity'`: the
     * assignment entity's own `@Entity()` names its table.
     */
    tableName?: string;
    /** @default 'channel' */
    scope?: AssignmentScope;
    /**
     * How the rows are stored. `junction`: the table is the junction table of the entity's
     * `channels` relation, keyed by the entity and the Channel or Store, and rows are added and
     * removed through that relation. `entity`: the assignment entity is a table of its own, with its
     * own primary key, such as {@link Listing}. Its rows are inserted and deleted directly, and the
     * entity has no `channels` relation.
     *
     * @default 'junction'
     */
    storage?: 'junction' | 'entity';
    /**
     * Columns which are NULL on every row this registration reads and writes. The table may hold other
     * rows, such as the Listings of Sellers (`sellerId` set), which are not assignments of the entity.
     */
    rowFilter?: Record<string, null>;
    /**
     * The column which says whether a row in a Store lists the entity there, its value when it does,
     * and the value which takes the entity off sale.
     *
     * @default { property: 'enabled', listed: true, offSale: false }
     */
    listedWhen?: { property: string; listed: unknown; offSale: unknown };
    /**
     * For an entity which has no owner columns of its own, such as ProductVariant: the owned entity
     * whose owner it follows, and the property holding that entity's id, e.g. `productId`.
     */
    ownerVia?: { entity: () => Type<any>; idProperty: string };
}

const DEFAULT_LISTED_WHEN = { property: 'enabled', listed: true, offSale: false };

/**
 * Returns the column, and values, which say whether a row of the assignment entity lists its entity
 * in a Store. See {@link RegisteredAssignmentEntityOptions}.
 */
export function getListedWhen(options: Pick<RegisteredAssignmentEntityOptions, 'listedWhen'>): {
    property: string;
    listed: unknown;
    offSale: unknown;
} {
    return options.listedWhen ?? DEFAULT_LISTED_WHEN;
}

/**
 * Returns the SQL conditions, joined with `AND`, of the row filter of an assignment entity for the row
 * at `alias`, with a leading ` AND `, or an empty string if it has none.
 */
export function rowFilterSql(options: Pick<RegisteredAssignmentEntityOptions, 'rowFilter'>, alias: string) {
    return Object.keys(options.rowFilter ?? {})
        .map(column => ` AND ${alias}.${column} IS NULL`)
        .join('');
}

const registry = new Map<Type<any>, RegisteredAssignmentEntityOptions>();

/**
 * @description
 * Returns the options of every class declared with `@ChannelAssignmentEntity()` or
 * `@StoreAssignmentEntity()`, keyed by class.
 */
export function getChannelAssignmentEntities(): Map<Type<any>, RegisteredAssignmentEntityOptions> {
    return registry;
}

/**
 * The property, and column, which holds the id of the Channel or Store of an assignment row:
 * `channelId` or `storeId`.
 */
export function getAssignmentScopeIdProperty(options: { scope?: AssignmentScope }): 'channelId' | 'storeId' {
    return options.scope === 'store' ? 'storeId' : 'channelId';
}

/**
 * The id, in the given context, of the Channel or Store whose assignment rows hold the values of
 * Store-scoped custom fields: the Store id for Store assignment rows (`storeId`), and the Channel
 * id for the others. `undefined` when the context has none, as in `RequestContext.empty()`, or in
 * a global context without a Store, which reads no Store-scoped values.
 *
 * Takes the context's shape rather than RequestContext, to keep this module free of imports.
 */
export function getAssignmentScopeId(
    ctx: { readonly channelId: ID; readonly store?: { readonly id: ID } },
    scopeIdProperty: 'channelId' | 'storeId',
): ID | undefined {
    // TODO(v4-channels P11-2): the Channel rows (e.g. OrderChannel) hold Store-scoped values by Channel id, which is the Store id under the mirror.
    return scopeIdProperty === 'storeId' ? ctx.store?.id : (ctx.channelId ?? undefined);
}

/**
 * The property under which a channel assignment row of the active Channel is loaded onto an entity,
 * by the ListQueryBuilder (the `loadChannelAssignment` option) or the TransactionalConnection. Not a
 * column, nor part of the GraphQL schema.
 *
 * @internal
 */
export const LOADED_CHANNEL_ASSIGNMENT_PROPERTY = 'lqb__channelAssignment';
