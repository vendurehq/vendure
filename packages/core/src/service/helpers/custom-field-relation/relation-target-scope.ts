import { ID, Type } from '@vendure/common/lib/shared-types';
import { DataSource, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { applyOwnerFilter, buildOwnerCondition } from '../../../connection/scope/owner-filter';
import { isPoolScoped } from '../../../connection/scope/pool-scope';
import { getStoreCatalogAssignment } from '../../../connection/scope/store-catalog-membership';
import { getStoreScope, StoreScope } from '../../../connection/scope/store-scope';
import { EntityOwner } from '../../../connection/types';
import { AssetUsage } from '../../../entity/asset/asset-usage';
import { Asset } from '../../../entity/asset/asset.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { Order } from '../../../entity/order/order.entity';
import { PaymentMethod } from '../../../entity/payment-method/payment-method.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingMethod } from '../../../entity/shipping-method/shipping-method.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { getStoreAssignmentOf } from '../../../entity/store-assignment/store-assignment-registry';
import { restrictToVisibleCustomers } from '../customer-store-link/customer-visibility';
import { isCatalogEntityReadByOwner } from '../scope/catalog-read-by-owner';
import { applyReadableOptionGroupFilter } from '../scope/option-group-readability';
import { getReadScope } from '../scope/owner-scope';

/**
 * How the target entity of a relation custom field is scoped. Decides which related entities a
 * relation custom field may link to, and which it returns.
 */
export interface RelationTargetScope {
    /**
     * The target has a `channels` relation, or is listed in Stores (a ProductVariant). Only entities
     * in the active Store, or its Store, can be linked, and only those are returned. The catalog
     * entities which are read by owner only, such as a Facet or an Asset, and the Promotions,
     * ShippingMethods and PaymentMethods, are `owned` instead, an Order is `order`, and a
     * StockLocation is `stockLocation`.
     */
    channelAware: boolean;
    /**
     * The target is a StockLocation. Only the locations which serve the Store of the context can be
     * linked, and only those are returned (see `restrictToStoreStockLocations()`), except in a
     * global admin context.
     */
    stockLocation: boolean;
    /**
     * The target is an Order. Only the Orders which a read in the context sees can be linked, and
     * only those are returned (see `restrictToVisibleOrders()`).
     */
    order: boolean;
    /**
     * The target has a `deletedAt` column. The Shop API does not return soft-deleted entities.
     */
    softDeletable: boolean;
    /**
     * The target is a Product or ProductVariant. The Shop API returns only those available in the
     * active Store (see `StoreEnabledChecker`).
     */
    storeEnabled: boolean;
    /**
     * The target is a StoreAware entity or a Store record. Only entities in the Store of the
     * context can be linked, and only those are returned, except in a global admin context (see
     * `ReadScope.filterStoreId`). Product and Collection are `channelAware` instead.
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
     * are returned, except in a global admin context (see `ReadScope.owners`).
     */
    owned: boolean;
    /**
     * The target is an Asset. Only the library Assets can be linked, and only those are returned:
     * the system Assets, such as administrator avatars, belong to no catalog.
     */
    libraryAssets: boolean;
    /**
     * The target is a ProductOptionGroup (`group`) or a ProductOption (`option`). Only the groups
     * which can be read in the context, and the options of those groups, can be linked, and only
     * those are returned (see `applyReadableOptionGroupFilter()`).
     */
    optionGroup?: 'group' | 'option';
    /**
     * The target is a Customer. In the Admin API, only the Customers which the administrator may
     * see can be linked, and only those are returned (see `restrictToVisibleCustomers()`).
     */
    customerVisibility: boolean;
}

/** The commerce entities which an owner Store or Seller scopes, rather than their Store rows. */
const OWNED_COMMERCE_ENTITIES: Array<Type<any>> = [Promotion, ShippingMethod, PaymentMethod];

function extendsOrIs(type: Type<any>, base: Type<any>): boolean {
    return type === base || type.prototype instanceof base;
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
        const optionGroup = extendsOrIs(entity, ProductOptionGroup)
            ? 'group'
            : extendsOrIs(entity, ProductOption)
              ? 'option'
              : undefined;
        const order = extendsOrIs(entity, Order);
        const stockLocation = extendsOrIs(entity, StockLocation);
        // Their Store rows decide nothing: the owner decides where they apply
        const readByOwner =
            isCatalogEntityReadByOwner(entity) || OWNED_COMMERCE_ENTITIES.some(t => extendsOrIs(entity, t));
        // A StockLocation's `stock_location_store` rows say which Stores it serves, also when disabled
        const channelAware =
            !stockLocation &&
            ((!!getStoreAssignmentOf(entity) && !readByOwner && !order) ||
                !!getStoreCatalogAssignment(entity));
        scope = {
            channelAware,
            order,
            stockLocation,
            softDeletable: hasColumn('deletedAt'),
            storeEnabled: entity === Product || entity === ProductVariant,
            storeScope: storeScope === 'storeAssignment' ? undefined : storeScope,
            poolScoped: isPoolScoped(metadata),
            owned:
                !channelAware &&
                !storeScope &&
                !optionGroup &&
                !order &&
                !stockLocation &&
                hasColumn('ownerStoreId') &&
                hasColumn('ownerSellerId'),
            libraryAssets: extendsOrIs(entity, Asset),
            optionGroup,
            customerVisibility: extendsOrIs(entity, Customer),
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
        scope.order ||
        scope.stockLocation ||
        scope.softDeletable ||
        scope.storeEnabled ||
        !!scope.storeScope ||
        scope.poolScoped ||
        scope.owned ||
        scope.libraryAssets ||
        !!scope.optionGroup ||
        scope.customerVisibility
    );
}

/**
 * Limits a query of the target entity, at `alias`, to the `owned` entities, library Assets and
 * Customers the context may read (see {@link RelationTargetScope}). With a `storeId`, the owned entities are
 * the global ones and those of that Store. Not for a Seller context, which reads only its Seller's
 * own rows (see `restrictToSellerRows()`).
 *
 * `includesSellerAssets` is for reading the values of a field: the Assets of a Seller are then
 * included, as `isAssetShownWithHost()` says. Leave it out to check which entities may be linked.
 */
export function restrictToReadableOwnersAndCustomers(
    ctx: RequestContext,
    qb: SelectQueryBuilder<any>,
    alias: string,
    scope: RelationTargetScope,
    storeId?: ID,
    includesSellerAssets = false,
): void {
    if (scope.owned) {
        const owners: readonly EntityOwner[] | undefined =
            storeId != null ? [{ kind: 'global' }, { kind: 'store', storeId }] : getReadScope(ctx).owners;
        if (owners && includesSellerAssets && scope.libraryAssets) {
            const { condition, parameters } = buildOwnerCondition(alias, owners);
            qb.andWhere(`(${condition} OR ${alias}.ownerSellerId IS NOT NULL)`, parameters);
        } else if (owners) {
            applyOwnerFilter(qb, owners, alias);
        }
    }
    if (scope.libraryAssets) {
        qb.andWhere(`${alias}.usage = :libraryAssetUsage`, { libraryAssetUsage: AssetUsage.LIBRARY });
    }
    restrictToReadableOptionGroups(ctx, qb, alias, scope);
    if (scope.customerVisibility) {
        restrictToVisibleCustomers(ctx, qb, alias);
    }
}

/**
 * Limits a query of a ProductOptionGroup or ProductOption target, at `alias`, to the groups which
 * can be read in the context and the options of those groups (see {@link RelationTargetScope}).
 * Also for a Seller context, which reads its own groups only.
 */
export function restrictToReadableOptionGroups(
    ctx: RequestContext,
    qb: SelectQueryBuilder<any>,
    alias: string,
    scope: RelationTargetScope,
): void {
    if (scope.optionGroup === 'group') {
        applyReadableOptionGroupFilter(ctx, qb, alias);
    } else if (scope.optionGroup === 'option') {
        const groupAlias = `${alias}_group`;
        qb.innerJoin(`${alias}.group`, groupAlias);
        applyReadableOptionGroupFilter(ctx, qb, groupAlias);
    }
}
