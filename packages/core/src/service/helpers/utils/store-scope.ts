import { ID } from '@vendure/common/lib/shared-types';
import { EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { getChannelAssignmentEntities } from '../../../entity/channel-assignment/channel-assignment-registry';
import { Channel } from '../../../entity/channel/channel.entity';
import { getStoreRecordEntities } from '../../../entity/store-record/store-record-registry';
import { Store } from '../../../entity/store/store.entity';

import { getStoreIdOfRead } from './owner-scope';

/**
 * How an entity is scoped to Stores:
 *
 * - `storeAware`: a {@link StoreAware} entity, with a many-to-many `stores` relation to Store.
 * - `storeAssignment`: a ChannelAware entity whose `channels` relation is keyed by Store, through a
 *   Store assignment entity (see {@link StoreAssignmentEntity}), such as Product and Collection.
 *   While every Store mirrors a Channel and has its id, the relation reads the Store's rows.
 * - `storeRecord`: a {@link StoreRecord}, declared with {@link StoreRecordColumns}.
 */
export type StoreScope = 'storeAware' | 'storeAssignment' | 'storeRecord';

/**
 * Returns how the entity of the given metadata is scoped to Stores, or `undefined` if it is not.
 */
export function getStoreScope(metadata: EntityMetadata): StoreScope | undefined {
    // Cached per metadata: it is read on every scoped query. `null` caches "not scoped to Stores".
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
    if (
        metadata.relations.some(
            r => r.propertyName === 'stores' && r.isManyToMany && r.inverseEntityMetadata.target === Store,
        )
    ) {
        return 'storeAware';
    }
    const inheritanceTree = metadata.inheritanceTree;
    if (
        metadata.relations.some(
            r =>
                r.propertyName === 'channels' && r.isManyToMany && r.inverseEntityMetadata.target === Channel,
        ) &&
        // Rows which only hold custom field values do not say which Stores the entity is in
        Array.from(getChannelAssignmentEntities().values()).some(
            options =>
                options.scope === 'store' &&
                !options.valuesOnly &&
                inheritanceTree.includes(options.entity()),
        )
    ) {
        return 'storeAssignment';
    }
    const storeRecordEntities = getStoreRecordEntities();
    if (inheritanceTree.some(target => storeRecordEntities.has(target as any))) {
        return 'storeRecord';
    }
    return undefined;
}

/**
 * Limits the query to the rows of the given alias which are in the given Store: assigned to it, for
 * a StoreAware entity, or belonging to it, for a Store record.
 *
 * Entities scoped by `storeAssignment` (Product and Collection) are limited by
 * `ChannelAssignmentService.restrictToChannel()` instead, with the Store's id as the Channel id: it
 * also finds the members a Store has without a row, such as the global ones of an `ALL` Store.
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
 * `undefined` for no limit. A global context outside the Shop API sees every Store's: a global
 * administrator, or a job working on global data. Any other context sees what
 * {@link getStoreIdOfRead} gives it: its own Store's, throwing without one, or in a Seller context
 * the Seller's own rows, which a caller limits with {@link restrictToSellerRows}.
 */
export function getReadStoreId(ctx: RequestContext): ID | undefined {
    if (ctx.isGlobal && ctx.apiType !== 'shop') {
        return undefined;
    }
    return getStoreIdOfRead(ctx);
}
