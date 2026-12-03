import { ID, Type } from '@vendure/common/lib/shared-types';
import { EntityManager, SelectQueryBuilder } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import { getChannelAssignmentEntities } from '../../../entity/channel-assignment/channel-assignment-registry';
import { getOwnedEntities } from '../../../entity/owner/owner-registry';
import { Store, StoreGlobalCatalog } from '../../../entity/store/store.entity';

/**
 * @description
 * Which condition `ChannelAssignmentService.storeCatalogCondition()` builds for a Product or
 * Collection in a {@link Store}:
 *
 * - `member`: the entity is in the Store. It has a row in the Store, or the Store owns it, or it is
 *   global and the Store's `globalCatalog` is `ALL`. The Admin API lists and finds members.
 * - `listed`: the entity is a member, and its row in the Store, if it has one, is enabled. A
 *   member whose row has `enabled: false` is off sale in the Store.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export type StoreCatalogCondition = 'member' | 'listed';

/**
 * `withoutRow`: the entity is a member of the Store even without a row there: the Store owns it,
 * or it is global and the Store is `ALL`.
 */
type ConditionKind = StoreCatalogCondition | 'withoutRow';

/**
 * The Store assignment entity of a catalog entity (Product or Collection), and its key column.
 */
interface StoreCatalogAssignment {
    target: Type<any>;
    entityIdProperty: string;
}

const assignmentCache = new Map<Type<any>, StoreCatalogAssignment | null>();

/**
 * Returns the Store assignment entity of an owned catalog entity such as Product or Collection, or
 * undefined for any other entity, whose rows alone decide where it is.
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
 * The parameters are set on the query. The condition uses subqueries rather than joins, so it can
 * be added to any query on the entity, also a subquery.
 *
 * @internal Injectables use `ChannelAssignmentService.storeCatalogCondition()`.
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
    const n = nextSuffix(qb);
    const storeParam = `storeCatalog${n}Store`;
    qb.setParameter(storeParam, storeId);
    return buildCondition(qb, assignment, alias, `:${storeParam}`, condition, n);
}

/**
 * Like {@link storeCatalogCondition}, but throws for an entity which has no Store assignment entity.
 *
 * @internal
 */
export function storeCatalogConditionOrThrow(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    storeId: ID,
    condition: StoreCatalogCondition,
): string {
    const result = storeCatalogCondition(qb, entityType, alias, storeId, condition);
    if (!result) {
        throw new InternalServerError(`${entityType.name} has no Store assignment entity`);
    }
    return result;
}

/**
 * Limits the query to the entities at `alias` which are in the Channel: for a Product or
 * Collection, the members of the Store with the Channel's id; for any other ChannelAware entity,
 * those assigned to the Channel.
 *
 * @internal
 */
export function restrictToChannel(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    channelId: ID,
): void {
    // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
    const member = storeCatalogCondition(qb, entityType, alias, channelId, 'member');
    if (member) {
        qb.andWhere(member);
        return;
    }
    const channelAlias = `${alias}__inChannel`;
    qb.innerJoin(`${alias}.channels`, channelAlias, `${channelAlias}.id = :${channelAlias}Id`, {
        [`${channelAlias}Id`]: channelId,
    });
}

/**
 * Returns the ids of the Stores of which each of the entities is a member (`member`), or a member
 * without a row (`withoutRow`), keyed by entity id. Limited to the given Stores, if any. One query,
 * built on the same condition as {@link storeCatalogCondition}.
 *
 * @internal Injectables use `ChannelAssignmentService.getStoreIdsOfMembers()`.
 */
export async function getStoreIdsOf(
    manager: EntityManager,
    entityType: Type<any>,
    entityIds: ID[],
    condition: 'member' | 'withoutRow',
    storeIds?: ID[],
): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>(entityIds.map(id => [String(id), []]));
    const assignment = getStoreCatalogAssignment(entityType);
    if (!assignment || !entityIds.length || storeIds?.length === 0) {
        return result;
    }
    const qb = manager
        .getRepository(Store)
        .createQueryBuilder('store')
        .select('store.id', 'storeId')
        .addSelect('entity.id', 'entityId')
        .innerJoin(entityType, 'entity', 'entity.id IN (:...storeCatalogEntityIds)', {
            storeCatalogEntityIds: entityIds,
        });
    if (storeIds) {
        qb.andWhere('store.id IN (:...storeCatalogStoreIds)', { storeCatalogStoreIds: storeIds });
    }
    const n = nextSuffix(qb);
    qb.andWhere(buildCondition(qb, assignment, 'entity', 'store.id', condition, n));
    const rows: Array<{ storeId: ID; entityId: ID }> = await qb.getRawMany();
    for (const row of rows) {
        result.get(String(row.entityId))?.push(String(row.storeId));
    }
    return result;
}

/**
 * Builds the condition for the Store given as an SQL expression: a parameter, or a column of the
 * query such as `store.id`.
 */
function buildCondition(
    qb: SelectQueryBuilder<any>,
    assignment: StoreCatalogAssignment,
    alias: string,
    storeRef: string,
    condition: ConditionKind,
    n: number,
): string {
    const allParam = `storeCatalog${n}All`;
    const enabledParam = `storeCatalog${n}Enabled`;
    qb.setParameter(allParam, StoreGlobalCatalog.ALL);

    const row = (enabledOnly: boolean) => {
        const rowAlias = `${alias}__storeRow${n}${enabledOnly ? 'e' : ''}`;
        const sub = qb
            .subQuery()
            .select('1')
            .from(assignment.target, rowAlias)
            .where(`${rowAlias}.${assignment.entityIdProperty} = ${alias}.id`)
            .andWhere(`${rowAlias}.storeId = ${storeRef}`);
        if (enabledOnly) {
            qb.setParameter(enabledParam, true);
            sub.andWhere(`${rowAlias}.enabled = :${enabledParam}`);
        }
        return `EXISTS ${sub.getQuery()}`;
    };
    const storeAlias = `${alias}__store${n}`;
    const storeIsAll = `EXISTS ${qb
        .subQuery()
        .select('1')
        .from(Store, storeAlias)
        .where(`${storeAlias}.id = ${storeRef}`)
        .andWhere(`${storeAlias}.globalCatalog = :${allParam}`)
        .getQuery()}`;
    const withoutRow =
        `${alias}.ownerStoreId = ${storeRef} OR ` +
        `(${alias}.ownerStoreId IS NULL AND ${alias}.ownerSellerId IS NULL AND ${storeIsAll})`;

    // TODO(v4-channels P1-3): a listed Product's variants are in a Store only through their own Channel rows, so in an ALL Store it may have none.
    switch (condition) {
        case 'withoutRow':
            return `(${withoutRow})`;
        case 'member':
            return `(${row(false)} OR ${withoutRow})`;
        case 'listed':
            return `(${row(true)} OR (NOT ${row(false)} AND (${withoutRow})))`;
    }
}

/**
 * A suffix for the parameter and alias names of one condition, unused in the query and the
 * queries it is a subquery of. The same query gives the same SQL text on every call.
 */
function nextSuffix(qb: SelectQueryBuilder<any>): number {
    let root: any = qb;
    while (root.parentQueryBuilder) {
        root = root.parentQueryBuilder;
    }
    const parameters = root.expressionMap.parameters as Record<string, unknown>;
    let n = 0;
    while (`storeCatalog${n}All` in parameters) {
        n++;
    }
    // Reserved at once, so that a nested condition built before this one sets it gets its own
    root.setParameter(`storeCatalog${n}All`, StoreGlobalCatalog.ALL);
    return n;
}
