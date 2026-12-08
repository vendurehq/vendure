import { Type } from '@vendure/common/lib/shared-types';

// Kept free of entity imports, so that code which only needs the registry (e.g. DataSource
// initialization) doesn't load the entity graph.

export interface StoreAssignmentBaseOptions {
    /**
     * The entity which is assigned to Stores.
     */
    entity: () => Type<any>;
    /**
     * The property name of the relation to the entity. The id column is this name + `Id`,
     * e.g. `product` → `productId`, matching the junction table's column under the default
     * naming strategy.
     */
    entityProperty: string;
    /**
     * The junction table of the entity's Store assignment.
     */
    tableName: string;
}

/**
 * What the rows of an assignment entity are keyed by: always a Store (`storeId`).
 */
export type AssignmentScope = 'store';

/**
 * The options of a registered assignment entity: those it was declared with, and its scope.
 */
export interface RegisteredAssignmentEntityOptions extends Omit<StoreAssignmentBaseOptions, 'tableName'> {
    /**
     * The junction table of the entity's Store assignment. Not used with `storage: 'entity'`: the
     * assignment entity's own `@Entity()` names its table.
     */
    tableName?: string;
    /** @default 'store' */
    scope?: AssignmentScope;
    /**
     * How the rows are stored. `junction`: the table is the junction table keyed by the entity and
     * the Store. `entity`: the assignment entity is a table of its own, with its own primary key,
     * such as {@link Listing} or {@link CustomerStore}.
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
 * Returns the options of every class declared with `@StoreAssignmentEntity()`, keyed by class.
 */
export function getChannelAssignmentEntities(): Map<Type<any>, RegisteredAssignmentEntityOptions> {
    return registry;
}

/**
 * The property, and column, which holds the id of the Store of an assignment row: `storeId`.
 */
export function getAssignmentScopeIdProperty(_options: { scope?: AssignmentScope }): 'storeId' {
    return 'storeId';
}

/**
 * The property under which a Store assignment row of the active Store is loaded onto an entity,
 * by the ListQueryBuilder (the `loadChannelAssignment` option) or the TransactionalConnection. Not a
 * column, nor part of the GraphQL schema.
 *
 * @internal
 */
export const LOADED_CHANNEL_ASSIGNMENT_PROPERTY = 'lqb__channelAssignment';
