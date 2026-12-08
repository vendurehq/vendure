import { ID } from '@vendure/common/lib/shared-types';
import { EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { getChannelAssignmentEntities } from '../../../entity/channel-assignment/channel-assignment-registry';
import { getStoreRecordEntities } from '../../../entity/store-record/store-record-registry';
import { Store } from '../../../entity/store/store.entity';
import { getStoreCatalogAssignment } from '../channel-assignment/store-catalog-membership';

import { getStoreIdOfRead } from './owner-scope';

/**
 * How an entity is scoped to Stores:
 *
 * - `storeAware`: a {@link StoreAware} entity, with a many-to-many `stores` relation to Store
 *   (e.g. StockLocation, or a plugin StoreAware entity).
 * - `storeAssignment`: a catalog entity whose Store membership has implicit rules (owner Store or
 *   `globalCatalog: ALL`), registered with `@StoreAssignmentEntity` (Product, Collection,
 *   ProductVariant).
 * - `storeRecord`: a {@link StoreRecord}, declared with {@link StoreRecordColumns}, or Order.
 */
export type StoreScope = 'storeAware' | 'storeAssignment' | 'storeRecord';

/**
 * Returns how the entity of the given metadata is scoped to Stores, or `undefined` if it is not.
 */
export function getStoreScope(metadata: EntityMetadata): StoreScope | undefined {
    const cached = storeScopeCache.get(metadata);
    if (cached !== undefined) {
        return cached ?? undefined;
    }
    const scope = computeStoreScope(metadata);
    storeScopeCache.set(metadata, scope ?? null);
    return scope;
}

const storeScopeCache = new WeakMap<EntityMetadata, StoreScope | null>();

function computeStoreScope(metadata: EntityMetadata): StoreScope | undefined {
    const inheritanceTree = metadata.inheritanceTree;
    // Check catalog store-assignment entities first (Product, Collection, ProductVariant) because
    // they have implicit membership (ownerStoreId / globalCatalog: ALL) beyond explicit rows.
    if (
        Array.from(getChannelAssignmentEntities().values()).some(
            options => options.scope === 'store' && inheritanceTree.includes(options.entity()),
        ) &&
        inheritanceTree.some(target => getStoreCatalogAssignment(target as any) != null)
    ) {
        return 'storeAssignment';
    }
    if (
        metadata.relations.some(
            r => r.propertyName === 'stores' && r.isManyToMany && r.inverseEntityMetadata.target === Store,
        )
    ) {
        return 'storeAware';
    }
    const storeRecordEntities = getStoreRecordEntities();
    if (
        inheritanceTree.some(target => storeRecordEntities.has(target as any)) ||
        metadata.name === 'Order'
    ) {
        return 'storeRecord';
    }
    return undefined;
}

/**
 * Limits the query to the rows of the given alias which are in the given Store: assigned to it, for
 * a StoreAware entity, or belonging to it, for a Store record.
 *
 * Entities scoped by `storeAssignment` (Product, Collection, ProductVariant) are limited by
 * `storeCatalogCondition()` instead, which also finds implicit members.
 */
export function restrictToStore<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    scope: Exclude<StoreScope, 'storeAssignment'>,
    alias: string,
    storeId: ID,
): SelectQueryBuilder<T> {
    const parameter = `${alias}__storeId`;
    if (scope === 'storeAware') {
        const storeAlias = `${alias}__store`;
        return qb.innerJoin(`${alias}.stores`, storeAlias, `${storeAlias}.id = :${parameter}`, {
            [parameter]: storeId,
        });
    }
    return qb.andWhere(`${alias}.storeId = :${parameter}`, { [parameter]: storeId });
}

/**
 * The Store whose StoreAware entities and Store records a read in the given context sees, or
 * `undefined` for no limit. A global context outside the Shop API sees every Store's. Any other
 * context sees what {@link getStoreIdOfRead} gives it.
 */
export function getReadStoreId(ctx: RequestContext): ID | undefined {
    if (ctx.isGlobal && ctx.apiType !== 'shop') {
        return undefined;
    }
    return getStoreIdOfRead(ctx);
}
