import { ID, Type } from '@vendure/common/lib/shared-types';
import { DataSource, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { applyOwnerFilter } from '../../../connection/owner-filter';
import { EntityOwner } from '../../../connection/types';
import { Customer } from '../../../entity/customer/customer.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { getStoreCatalogAssignment } from '../channel-assignment/store-catalog-membership';
import { restrictToVisibleCustomers } from '../customer-store-link/customer-visibility';
import { isCatalogEntityReadByOwner } from '../utils/catalog-read-by-owner';
import { getReadableOwners } from '../utils/owner-scope';
import { isPoolScoped } from '../utils/pool-scope';
import { getStoreScope, StoreScope } from '../utils/store-scope';

/**
 * How the target entity of a relation custom field is scoped. Decides which related entities a
 * relation custom field may link to, and which it returns.
 */
export interface RelationTargetScope {
    /**
     * The target has a `channels` relation, or is listed in Stores (a ProductVariant). Only entities
     * in the active Channel, or its Store, can be linked, and only those are returned. The catalog
     * entities which are read by owner only, such as a Facet or an Asset, are `owned` instead.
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
    /**
     * The target is {@link Owned} and neither `channelAware` nor `storeScope`d, such as a PriceList.
     * Only the global entities and those of the Store of the context can be linked, and only those
     * are returned, except in a global admin context (see `getReadableOwners()`).
     */
    owned: boolean;
    /**
     * The target is read by the owner of the entity it belongs to: a ProductOption by the owner of
     * its ProductOptionGroup. The value is the relation to that entity.
     */
    ownedThrough?: string;
    /**
     * The target is a Customer. In the Admin API, only the Customers which the administrator may
     * see can be linked, and only those are returned (see `restrictToVisibleCustomers()`).
     */
    customerVisibility: boolean;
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
        const hasColumn = (name: string) => metadata.columns.some(c => c.propertyPath === name);
        // A ProductVariant has no `channels` relation: its Listings say which Stores list it
        const channelAware =
            (metadata.relations.some(r => r.propertyPath === 'channels') &&
                !isCatalogEntityReadByOwner(entity)) ||
            !!getStoreCatalogAssignment(entity);
        scope = {
            channelAware,
            softDeletable: hasColumn('deletedAt'),
            channelEnabled: entity === Product || entity === ProductVariant,
            storeScope: storeScope === 'storeAssignment' ? undefined : storeScope,
            poolScoped: isPoolScoped(metadata),
            owned: !channelAware && !storeScope && hasColumn('ownerStoreId') && hasColumn('ownerSellerId'),
            ownedThrough: entity === ProductOption ? 'group' : undefined,
            customerVisibility: entity === Customer,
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
        scope.poolScoped ||
        scope.owned ||
        !!scope.ownedThrough ||
        scope.customerVisibility
    );
}

/**
 * Limits a query of the target entity, at `alias`, to the `owned` entities and Customers the
 * context may read (see {@link RelationTargetScope}). With a `storeId`, the owned entities are
 * the global ones and those of that Store. Not for a Seller context, which reads only its Seller's
 * own rows (see `restrictToSellerRows()`).
 */
export function restrictToReadableOwnersAndCustomers(
    ctx: RequestContext,
    qb: SelectQueryBuilder<any>,
    alias: string,
    scope: RelationTargetScope,
    storeId?: ID,
): void {
    if (scope.owned || scope.ownedThrough) {
        const owners: EntityOwner[] | undefined =
            storeId != null ? [{ kind: 'global' }, { kind: 'store', storeId }] : getReadableOwners(ctx);
        if (owners && scope.ownedThrough) {
            const ownerAlias = `${alias}_${scope.ownedThrough}`;
            qb.innerJoin(`${alias}.${scope.ownedThrough}`, ownerAlias);
            applyOwnerFilter(qb, owners, ownerAlias);
        } else if (owners) {
            applyOwnerFilter(qb, owners, alias);
        }
    }
    if (scope.customerVisibility) {
        restrictToVisibleCustomers(ctx, qb, alias);
    }
}
