import { Type } from '@vendure/common/lib/shared-types';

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
export interface RegisteredAssignmentEntityOptions extends ChannelAssignmentEntityOptions {
    /** @default 'channel' */
    scope?: AssignmentScope;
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
 * The property under which a channel assignment row of the active Channel is loaded onto an entity,
 * by the ListQueryBuilder (the `loadChannelAssignment` option) or the TransactionalConnection. Not a
 * column, nor part of the GraphQL schema.
 *
 * @internal
 */
export const LOADED_CHANNEL_ASSIGNMENT_PROPERTY = 'lqb__channelAssignment';
