import { Type } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';

import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { getStoreCatalogAssignment } from '../channel-assignment/store-catalog-membership';
import { isPoolScoped } from '../utils/pool-scope';
import { getStoreScope, StoreScope } from '../utils/store-scope';

/**
 * How the target entity of a relation custom field is scoped. Decides which related entities a
 * relation custom field may link to, and which it returns.
 */
export interface RelationTargetScope {
    /**
     * The target has a `channels` relation, or is listed in Stores (a ProductVariant). Only entities
     * in the active Channel, or its Store, can be linked, and only those are returned.
     */
    channelAware: boolean;
    /**
     * The target has a `deletedAt` column. The Shop API does not return soft-deleted entities.
     */
    softDeletable: boolean;
    /**
     * The target is a Product or ProductVariant. The Shop API returns only those available in the
     * active Channel (see `ChannelEnabledChecker`).
     */
    channelEnabled: boolean;
    /**
     * The target is a StoreAware entity or a Store record. Only entities in the Store of the
     * context can be linked, and only those are returned, except in a global admin context (see
     * `getReadStoreId()`). Product and Collection are `channelAware` instead.
     */
    storeScope?: Exclude<StoreScope, 'storeAssignment'>;
    /**
     * The target is {@link PoolScoped}, such as a Customer. Only entities in the pool which the
     * context reads can be linked, and only those are returned (see `getReadPoolId()`).
     */
    poolScoped: boolean;
}

const cache = new WeakMap<DataSource, Map<Type<any>, RelationTargetScope>>();

export function getRelationTargetScope(dataSource: DataSource, entity: Type<any>): RelationTargetScope {
    let byEntity = cache.get(dataSource);
    if (!byEntity) {
        byEntity = new Map();
        cache.set(dataSource, byEntity);
    }
    let scope = byEntity.get(entity);
    if (!scope) {
        const metadata = dataSource.getMetadata(entity);
        const storeScope = getStoreScope(metadata);
        scope = {
            // A ProductVariant has no `channels` relation: its Listings say which Stores list it
            channelAware:
                metadata.relations.some(r => r.propertyPath === 'channels') ||
                !!getStoreCatalogAssignment(entity),
            softDeletable: metadata.columns.some(c => c.propertyPath === 'deletedAt'),
            channelEnabled: entity === Product || entity === ProductVariant,
            storeScope: storeScope === 'storeAssignment' ? undefined : storeScope,
            poolScoped: isPoolScoped(metadata),
        };
        byEntity.set(entity, scope);
    }
    return scope;
}

/**
 * Whether reading the relation must go through a scoped query, rather than returning an
 * eager-loaded value as it is.
 */
export function isScopedRelationTarget(scope: RelationTargetScope): boolean {
    return (
        scope.channelAware ||
        scope.softDeletable ||
        scope.channelEnabled ||
        !!scope.storeScope ||
        scope.poolScoped
    );
}
