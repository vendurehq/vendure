import { ID, Type } from '@vendure/common/lib/shared-types';
import { EntityManager, In, SelectQueryBuilder } from 'typeorm';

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
 * `implicit`: the entity is a member of the Store even without a row there: the Store owns it, or
 * it is global and the Store is `ALL`.
 */
type ConditionKind = StoreCatalogCondition | 'implicit';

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
 * Like the `member` condition of {@link storeCatalogCondition}, for the Store given as an SQL
 * expression: a column of a surrounding or joined query, such as `store.id`. Its alias must be
 * lower case, because Postgres folds an unquoted name.
 *
 * @internal
 */
export function storeCatalogMemberCondition(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    storeRef: string,
): string | undefined {
    const assignment = getStoreCatalogAssignment(entityType);
    return assignment && buildCondition(qb, assignment, alias, storeRef, 'member', nextSuffix(qb));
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
 * without needing a row (`implicit`), keyed by entity id. Limited to the given Stores, if any.
 *
 * The Stores come from three simple queries, rather than from testing every Store against
 * {@link storeCatalogCondition}: the Stores of the entities' rows (for `member`), their owner Stores,
 * and, for global entities, the Stores whose `globalCatalog` is `ALL`. Together they are the
 * members that `buildCondition()` describes. The e2e suite `store-global-catalog` checks that the
 * two agree in each case: a row, the owner Store without a row, and a global entity without a row
 * in an `ALL` and in a `SELECTED` Store.
 *
 * @internal Injectables use `ChannelAssignmentService.getStoreIdsOfMembers()`.
 */
export async function getStoreIdsOf(
    manager: EntityManager,
    entityType: Type<any>,
    entityIds: ID[],
    condition: 'member' | 'implicit',
    storeIds?: ID[],
): Promise<Map<string, string[]>> {
    const result = new Map<string, Set<string>>(entityIds.map(id => [String(id), new Set<string>()]));
    const assignment = getStoreCatalogAssignment(entityType);
    if (!assignment || !entityIds.length || storeIds?.length === 0) {
        return new Map();
    }
    const inStores = (id: ID | null | undefined) =>
        id != null && (!storeIds || storeIds.some(storeId => String(storeId) === String(id)));
    const add = (entityId: ID, storeId: ID) => result.get(String(entityId))?.add(String(storeId));

    if (condition === 'member') {
        const rows: Array<Record<string, ID>> = await manager.getRepository(assignment.target).find({
            where: {
                [assignment.entityIdProperty]: In(entityIds),
                ...(storeIds ? { storeId: In(storeIds) } : {}),
            },
            select: { [assignment.entityIdProperty]: true, storeId: true } as any,
        });
        for (const row of rows) {
            add(row[assignment.entityIdProperty], row.storeId);
        }
    }
    const entities: Array<{ id: ID; ownerStoreId: ID | null; ownerSellerId: ID | null }> = await manager
        .getRepository(entityType)
        .find({
            where: { id: In(entityIds) },
            select: { id: true, ownerStoreId: true, ownerSellerId: true },
            loadEagerRelations: false,
        });
    const global = entities.filter(e => e.ownerStoreId == null && e.ownerSellerId == null);
    for (const entity of entities) {
        if (inStores(entity.ownerStoreId)) {
            add(entity.id, entity.ownerStoreId as ID);
        }
    }
    if (global.length) {
        const allStores = await manager.getRepository(Store).find({
            where: { globalCatalog: StoreGlobalCatalog.ALL, ...(storeIds ? { id: In(storeIds) } : {}) },
            select: { id: true },
        });
        for (const entity of global) {
            for (const store of allStores) {
                add(entity.id, store.id);
            }
        }
    }
    return new Map([...result].map(([id, set]) => [id, [...set]]));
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
    const implicitMember =
        `${alias}.ownerStoreId = ${storeRef} OR ` +
        `(${alias}.ownerStoreId IS NULL AND ${alias}.ownerSellerId IS NULL AND ${storeIsAll})`;

    // TODO(v4-channels P1-3): a listed Product's variants are in a Store only through their own Channel rows, so in an ALL Store it may have none.
    switch (condition) {
        case 'implicit':
            return `(${implicitMember})`;
        case 'member':
            return `(${row(false)} OR ${implicitMember})`;
        case 'listed':
            return `(${row(true)} OR (NOT ${row(false)} AND (${implicitMember})))`;
    }
}

/**
 * A number for the parameter and alias names of one condition, so that several conditions can be
 * added to one query. It is the lowest number not yet used by the query, or by the queries it is a
 * subquery of, whose parameters TypeORM shares. A counter would give different SQL text on every
 * call; this gives the same text for the same query.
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
