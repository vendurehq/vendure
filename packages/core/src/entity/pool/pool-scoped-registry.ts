import { Type } from '@vendure/common/lib/shared-types';

// Kept free of entity imports, as the owner and Store record registries are.

const poolScopedEntities = new Set<Type<any>>();

export function registerPoolScopedEntity(target: Type<any>) {
    poolScopedEntities.add(target);
}

/**
 * Returns the entities declared with `PoolScopedColumn`.
 */
export function getPoolScopedEntities(): ReadonlySet<Type<any>> {
    return poolScopedEntities;
}
