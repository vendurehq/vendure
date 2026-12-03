import { ID, Type } from '@vendure/common/lib/shared-types';
import { EntityManager, In, SelectQueryBuilder } from 'typeorm';

import { getChannelAssignmentEntities } from '../../../entity/channel-assignment/channel-assignment-registry';
import { getOwnedEntities } from '../../../entity/owner/owner-registry';
import { Store, StoreGlobalCatalog } from '../../../entity/store/store.entity';

/**
 * The Store assignment entity of a catalog entity (Product or Collection), and its key column.
 */
export interface StoreCatalogAssignment {
    target: Type<any>;
    entityIdProperty: string;
}

/**
 * Which of two conditions {@link storeCatalogCondition} builds:
 *
 * - `member`: the entity is in the Store. It has a row in the Store, or the Store owns it, or it is
 *   global and the Store's `globalCatalog` is `ALL`. The Admin API lists and finds members.
 * - `listed`: the entity is a member, and its row in the Store, if it has one, is enabled. A
 *   member with a row whose `enabled` is false is off sale in the Store.
 */
export type StoreCatalogCondition = 'member' | 'listed';

const assignmentCache = new Map<Type<any>, StoreCatalogAssignment | null>();
let parameterCount = 0;

/**
 * Returns the Store assignment entity of an owned catalog entity such as Product or Collection, or
 * undefined for any other entity, whose Store or Channel rows alone decide where it is.
 */
export function getStoreCatalogAssignment(entityType: Type<any>): StoreCatalogAssignment | undefined {
    if (!assignmentCache.has(entityType)) {
        assignmentCache.set(entityType, findStoreCatalogAssignment(entityType) ?? null);
    }
    return assignmentCache.get(entityType) ?? undefined;
}

function findStoreCatalogAssignment(entityType: Type<any>): StoreCatalogAssignment | undefined {
    if (!getOwnedEntities().has(entityType)) {
        return;
    }
    for (const [target, options] of getChannelAssignmentEntities()) {
        if (options.scope === 'store' && options.entity() === entityType) {
            return { target, entityIdProperty: `${options.entityProperty}Id` };
        }
    }
}

/**
 * Returns an SQL condition, for the where clause of the given query, that the entity at `alias` is
 * a member of the Store, or is listed in it: see {@link StoreCatalogCondition}. Returns undefined
 * for an entity which has no Store assignment entity.
 *
 * The parameters are set on the query, under names of their own. The condition uses subqueries
 * rather than joins, so it can be added to any query on the entity.
 */
export function storeCatalogCondition(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    storeId: ID,
    condition: StoreCatalogCondition,
): string | undefined {
    const assignment = getStoreCatalogAssignment(entityType);
    if (!assignment) {
        return;
    }
    const n = parameterCount++;
    const storeParam = `storeCatalog${n}Store`;
    const allParam = `storeCatalog${n}All`;
    const enabledParam = `storeCatalog${n}Enabled`;
    qb.setParameter(storeParam, storeId);

    const row = (enabledOnly: boolean) => {
        const rowAlias = `${alias}__storeRow${n}${enabledOnly ? 'e' : ''}`;
        const sub = qb
            .subQuery()
            .select('1')
            .from(assignment.target, rowAlias)
            .where(`${rowAlias}.${assignment.entityIdProperty} = ${alias}.id`)
            .andWhere(`${rowAlias}.storeId = :${storeParam}`);
        if (enabledOnly) {
            qb.setParameter(enabledParam, true);
            sub.andWhere(`${rowAlias}.enabled = :${enabledParam}`);
        }
        return `EXISTS ${sub.getQuery()}`;
    };
    qb.setParameter(allParam, StoreGlobalCatalog.ALL);
    const storeAlias = `${alias}__store${n}`;
    const storeIsAll = `EXISTS ${qb
        .subQuery()
        .select('1')
        .from(Store, storeAlias)
        .where(`${storeAlias}.id = :${storeParam}`)
        .andWhere(`${storeAlias}.globalCatalog = :${allParam}`)
        .getQuery()}`;
    const withoutRow =
        `${alias}.ownerStoreId = :${storeParam} OR ` +
        `(${alias}.ownerStoreId IS NULL AND ${alias}.ownerSellerId IS NULL AND ${storeIsAll})`;

    if (condition === 'member') {
        return `(${row(false)} OR ${withoutRow})`;
    }
    return `(${row(true)} OR (NOT ${row(false)} AND (${withoutRow})))`;
}

/**
 * Returns the ids of the given Stores in which the entity is a member without a row: its owner
 * Store, and every `ALL` Store if it is global. Removing it from one of these Stores writes a row
 * with `enabled: false` instead of deleting its row, because without a row it would still be listed.
 * Returns an empty list for an entity which has no Store assignment entity.
 */
export async function getStoresListingWithoutRow(
    manager: EntityManager,
    entityType: Type<any>,
    entityId: ID,
    storeIds: ID[],
): Promise<ID[]> {
    if (!storeIds.length || !getStoreCatalogAssignment(entityType)) {
        return [];
    }
    const entity = await manager.getRepository(entityType).findOne({
        where: { id: entityId },
        select: { id: true, ownerStoreId: true, ownerSellerId: true },
        loadEagerRelations: false,
    });
    if (!entity) {
        return [];
    }
    const ownerStoreIds = storeIds.filter(id => String(id) === String(entity.ownerStoreId));
    if (entity.ownerStoreId != null || entity.ownerSellerId != null) {
        return ownerStoreIds;
    }
    const allStores = await manager.getRepository(Store).find({
        where: { id: In(storeIds), globalCatalog: StoreGlobalCatalog.ALL },
        select: { id: true },
    });
    return allStores.map(store => store.id);
}
