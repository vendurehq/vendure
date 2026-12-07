import { ID, Type } from '@vendure/common/lib/shared-types';
import { EntityManager, In, IsNull, SelectQueryBuilder } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import {
    getChannelAssignmentEntities,
    getListedWhen,
    rowFilterSql,
} from '../../../entity/channel-assignment/channel-assignment-registry';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { getOwnedEntities } from '../../../entity/owner/owner-registry';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Store, StoreGlobalCatalog } from '../../../entity/store/store.entity';

/**
 * @description
 * Which condition `ChannelAssignmentService.storeCatalogCondition()` builds for a Product,
 * Collection or ProductVariant in a {@link Store}:
 *
 * - `member`: the entity is in the Store. It has a row in the Store, or the Store owns it, or it is
 *   global and the Store's `globalCatalog` is `ALL`. A ProductVariant follows the owner of its
 *   Product. The Admin API lists and finds members.
 * - `listed`: the entity is a member, and its row in the Store, if it has one, lists it. A member
 *   whose row has `enabled: false`, or a ProductVariant whose {@link Listing} is not `APPROVED`, is
 *   off sale in the Store.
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
 * The Store assignment entity of a catalog entity (Product, Collection or ProductVariant), its key
 * column, and the columns which decide where it is listed.
 */
interface StoreCatalogAssignment {
    target: Type<any>;
    entityIdProperty: string;
    /** See `RegisteredAssignmentEntityOptions.rowFilter` */
    rowFilter: Record<string, null>;
    /** The column of a row which lists the entity, and its value when it does */
    listedProperty: string;
    listedValue: unknown;
    /**
     * The entity which holds the owner columns, and the property of the entity holding its id: for a
     * ProductVariant, its Product and `productId`. Undefined if the entity has its own owner columns.
     */
    ownerVia?: { entity: Type<any>; idProperty: string };
}

const assignmentCache = new Map<Type<any>, StoreCatalogAssignment | null>();

/**
 * Returns the Store assignment entity of a catalog entity such as Product, Collection or
 * ProductVariant (its {@link Listing}), or undefined for any other entity, whose rows alone decide where it is.
 */
export function getStoreCatalogAssignment(entityType: Type<any>): StoreCatalogAssignment | undefined {
    if (!assignmentCache.has(entityType)) {
        assignmentCache.set(entityType, findStoreCatalogAssignment(entityType) ?? null);
    }
    return assignmentCache.get(entityType) ?? undefined;
}

function findStoreCatalogAssignment(entityType: Type<any>): StoreCatalogAssignment | undefined {
    for (const [target, options] of getChannelAssignmentEntities()) {
        if (options.scope !== 'store' || options.entity() !== entityType) {
            continue;
        }
        const ownerEntity = options.ownerVia ? options.ownerVia.entity() : entityType;
        if (!getOwnedEntities().has(ownerEntity)) {
            return;
        }
        const listedWhen = getListedWhen(options);
        return {
            target,
            entityIdProperty: `${options.entityProperty}Id`,
            rowFilter: options.rowFilter ?? {},
            listedProperty: listedWhen.property,
            listedValue: listedWhen.listed,
            ownerVia: options.ownerVia && { entity: ownerEntity, idProperty: options.ownerVia.idProperty },
        };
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
 * Limits the query to the entities at `alias` which are in the Channel: for a Product, Collection
 * or ProductVariant, the members of the Store with the Channel's id; for any other ChannelAware
 * entity, those assigned to the Channel.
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
 * @description
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * {@link ProductVariant} at `alias` is offered in the Store, so the search index has a row for it
 * in each of the Store's Markets. That is a member of the Store's catalog, with or without a
 * Listing, or a variant with an `APPROVED` Seller Listing in the Store. Deletion is not checked.
 *
 * @internal
 */
export function variantOfferedInStoreCondition(
    qb: SelectQueryBuilder<any>,
    alias: string,
    storeId: ID,
): string {
    const n = nextSuffix(qb);
    const listingAlias = `${alias}__sellerListing${n}`;
    const storeParam = `offeredInStore${n}Store`;
    const statusParam = `offeredInStore${n}Status`;
    qb.setParameters({ [storeParam]: storeId, [statusParam]: ListingStatus.APPROVED });
    const member = storeCatalogConditionOrThrow(qb, ProductVariant, alias, storeId, 'member');
    const sellerListing = qb
        .subQuery()
        .select('1')
        .from(Listing, listingAlias)
        .where(`${listingAlias}.productVariantId = ${alias}.id`)
        .andWhere(`${listingAlias}.storeId = :${storeParam}`)
        .andWhere(`${listingAlias}.sellerId IS NOT NULL`)
        .andWhere(`${listingAlias}.status = :${statusParam}`)
        .getQuery();
    return `(${member} OR EXISTS ${sellerListing})`;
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
        const rowFilter = Object.fromEntries(Object.keys(assignment.rowFilter).map(key => [key, IsNull()]));
        const rows: Array<Record<string, ID>> = await manager.getRepository(assignment.target).find({
            where: {
                [assignment.entityIdProperty]: In(entityIds),
                ...(storeIds ? { storeId: In(storeIds) } : {}),
                ...rowFilter,
            },
            select: { [assignment.entityIdProperty]: true, storeId: true } as any,
        });
        for (const row of rows) {
            add(row[assignment.entityIdProperty], row.storeId);
        }
    }
    const entities = await getOwners(manager, entityType, assignment, entityIds);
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
 * Returns the owner columns of each entity: its own, or those of the entity it follows (see
 * `StoreCatalogAssignment.ownerVia`).
 */
async function getOwners(
    manager: EntityManager,
    entityType: Type<any>,
    assignment: StoreCatalogAssignment,
    entityIds: ID[],
): Promise<Array<{ id: ID; ownerStoreId: ID | null; ownerSellerId: ID | null }>> {
    if (!assignment.ownerVia) {
        return manager.getRepository(entityType).find({
            where: { id: In(entityIds) },
            select: { id: true, ownerStoreId: true, ownerSellerId: true },
            loadEagerRelations: false,
        });
    }
    return manager
        .getRepository(entityType)
        .createQueryBuilder('entity')
        .innerJoin(assignment.ownerVia.entity, 'owner', `owner.id = entity.${assignment.ownerVia.idProperty}`)
        .select('entity.id', 'id')
        .addSelect('owner.ownerStoreId', 'ownerStoreId')
        .addSelect('owner.ownerSellerId', 'ownerSellerId')
        .where('entity.id IN (:...entityIds)', { entityIds })
        .getRawMany();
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
            .andWhere(`${rowAlias}.storeId = ${storeRef}${rowFilterSql(assignment, rowAlias)}`);
        if (enabledOnly) {
            qb.setParameter(enabledParam, assignment.listedValue);
            sub.andWhere(`${rowAlias}.${assignment.listedProperty} = :${enabledParam}`);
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
    const ownedBy = (ownerAlias: string) =>
        `${ownerAlias}.ownerStoreId = ${storeRef} OR ` +
        `(${ownerAlias}.ownerStoreId IS NULL AND ${ownerAlias}.ownerSellerId IS NULL AND ${storeIsAll})`;
    let implicitMember = ownedBy(alias);
    if (assignment.ownerVia) {
        // A ProductVariant follows the owner of its Product
        const ownerAlias = `${alias}__owner${n}`;
        implicitMember = `EXISTS ${qb
            .subQuery()
            .select('1')
            .from(assignment.ownerVia.entity, ownerAlias)
            .where(`${ownerAlias}.id = ${alias}.${assignment.ownerVia.idProperty}`)
            .andWhere(`(${ownedBy(ownerAlias)})`)
            .getQuery()}`;
    }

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
