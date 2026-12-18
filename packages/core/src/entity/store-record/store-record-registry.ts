import { Type } from '@vendure/common/lib/shared-types';

// Kept free of entity imports, as the owner and channel assignment registries are.

const storeRecordEntities = new Set<Type<any>>();

export function registerStoreRecordEntity(target: Type<any>) {
    storeRecordEntities.add(target);
}

/**
 * Returns the entities declared with `StoreRecordColumns`.
 */
export function getStoreRecordEntities(): ReadonlySet<Type<any>> {
    return storeRecordEntities;
}
