import { AssortmentMode } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { Brackets, EntityManager, In, IsNull, SelectQueryBuilder } from 'typeorm';

import { InternalServerError } from '../../../common/error/errors';
import { applyOwnerFilter, buildOwnerCondition } from '../../../connection/owner-filter';
import { EntityOwner } from '../../../connection/types';
import { AssetUsage } from '../../../entity/asset/asset-usage';
import { Asset } from '../../../entity/asset/asset.entity';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { getOwnedVia, getScopedEntities } from '../../../entity/scoped-entity-registry';
import {
    getStoreAssignmentEntities,
    getListedWhen,
    getStoreAssignmentOf,
    RegisteredAssignmentEntityOptions,
    rowFilterSql,
} from '../../../entity/store-assignment/store-assignment-registry';
import { Store } from '../../../entity/store/store.entity';

/**
 * @description
 * Which condition `StoreAssignmentService.storeCatalogCondition()` builds for a Product,
 * Collection or ProductVariant in a {@link Store}:
 *
 * - `member`: the entity is in the Store. It has a row in the Store, or the Store owns it, or it is
 *   global and the Store's `globalCatalog` is `ALL_EXCEPT`. A ProductVariant follows the owner of its
 *   Product. A ProductVariant with a Seller's `APPROVED` {@link Listing} in the Store is a member
 *   too, and so is its Product, because a Seller sells in a Store through its Listings alone. The
 *   Admin API lists and finds members.
 * - `listed`: the shop's own offer is in the Store: a row in the Store that lists it, or an
 *   implicit member without a row. A Seller's Listing does not make an entity listed. A row with
 *   `enabled: false`, or a ProductVariant whose own {@link Listing} is not `APPROVED`, takes it off
 *   sale in the Store.
 * - `offered`: the entity is `listed`, or a Seller sells it in the Store: a ProductVariant with a
 *   Seller's `APPROVED` Listing there, or a Product with such a variant. The Shop API catalog
 *   shows what is offered. Whether the shop's own offer is on sale is the `listed` condition. A
 *   Product is not checked for a price, for shop and Seller offers alike: a Product whose only
 *   offer has no price is offered, with no variants in the Shop API.
 * - `sellerOffered`: a Seller sells the entity in the Store, as for `offered`, whether or not the
 *   shop does.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export type StoreCatalogCondition = 'member' | 'listed' | 'offered' | 'sellerOffered';

/**
 * Options of the Store membership lookups, such as
 * {@link StoreAssignmentService.getStoreIdsOfMembers}.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export interface StoreMembershipOptions {
    /**
     * Whether a Seller's `APPROVED` Listing of a ProductVariant puts the variant and its Product in
     * the Store. Pass `false` for the Stores in which the shop itself has the entity, such as to
     * copy the variants which the shop sells there.
     *
     * @default true
     */
    sellerOffers?: boolean;
}

/**
 * `implicit`: the entity is a member of the Store even without a row there: the Store owns it, or
 * it is global and the Store is `ALL_EXCEPT`.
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
    /**
     * How a Seller's `APPROVED` Listing in the Store puts the entity in the Store's catalog: a
     * ProductVariant through its own Listings, a Product through those of its variants.
     */
    sellerOffers?: 'variant' | 'product';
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
    for (const [target, options] of getStoreAssignmentEntities()) {
        // Rows which only hold custom field values do not say which Stores list the entity
        if (options.valuesOnly || options.entity() !== entityType) {
            continue;
        }
        const ownedVia = getOwnedVia(entityType);
        const ownerEntity = ownedVia ? ownedVia.entity() : entityType;
        if (!getScopedEntities('owned').has(ownerEntity)) {
            return;
        }
        const listedWhen = getListedWhen(options);
        return {
            target,
            entityIdProperty: `${options.entityProperty}Id`,
            rowFilter: options.rowFilter ?? {},
            listedProperty: listedWhen.property,
            listedValue: listedWhen.listed,
            ownerVia: ownedVia && { entity: ownerEntity, idProperty: `${ownedVia.relation}Id` },
            sellerOffers:
                entityType === ProductVariant ? 'variant' : entityType === Product ? 'product' : undefined,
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
 * @internal Injectables use `StoreAssignmentService.storeCatalogCondition()`.
 */
export function storeCatalogCondition(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    storeId: ID,
    condition: StoreCatalogCondition,
    globalCatalog?: AssortmentMode,
): string | undefined {
    const assignment = getStoreCatalogAssignment(entityType);
    if (!assignment) {
        return;
    }
    const n = nextSuffix(qb);
    const storeParam = `storeCatalog${n}Store`;
    qb.setParameter(storeParam, storeId);
    return buildCondition(qb, assignment, alias, `:${storeParam}`, condition, n, globalCatalog);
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
    globalCatalog?: AssortmentMode,
): string {
    const result = storeCatalogCondition(qb, entityType, alias, storeId, condition, globalCatalog);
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
 * Limits the query to the entities at `alias` which are in the Store: for a Product, Collection or
 * ProductVariant, the members of the Store's catalog; for an entity whose Store rows only hold
 * Store-scoped custom field values (see {@link getStoreValuesAssignment}), those the Store reads by
 * owner; for any other entity with a Store assignment entity, those assigned to the Store.
 *
 * @internal
 */
export function restrictToStoreMembers(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    storeId: ID,
): void {
    const member = storeCatalogCondition(qb, entityType, alias, storeId, 'member');
    if (member) {
        qb.andWhere(member);
        return;
    }
    if (restrictToReadByOwner(qb, entityType, alias, storeId)) {
        return;
    }
    const assignment = getStoreAssignmentOf(entityType);
    if (!assignment) {
        throw new InternalServerError(`${entityType.name} has no Store assignment entity`);
    }
    const [target, options] = assignment;
    const rowAlias = `${alias}__inStore${nextSuffix(qb)}`;
    const subQuery = qb
        .subQuery()
        .select('1')
        .from(target, rowAlias)
        .where(`${rowAlias}.${options.entityProperty}Id = ${alias}.id`)
        .andWhere(`${rowAlias}.storeId = :${rowAlias}Id${rowFilterSql(options, rowAlias)}`)
        .getQuery();
    qb.andWhere(`EXISTS ${subQuery}`, {
        [`${rowAlias}Id`]: storeId,
    });
}

const valuesAssignmentCache = new Map<Type<any>, RegisteredAssignmentEntityOptions | null>();
// The registry size the cache was built for. A plugin's assignment entity can be registered after a
// type was looked up, so the cache, misses included, is dropped whenever the registry changes.
let valuesAssignmentCacheRegistrySize = -1;

/**
 * Returns the registered Store assignment entity of the entity, or of a class it extends, whose
 * rows only hold the values of its Store-scoped custom fields, such as that of an Asset, Facet,
 * FacetValue, ProductOptionGroup or ProductOption. Such an entity is read where its owner is (see
 * {@link restrictToStoreMembers}). Undefined for any other entity.
 *
 * @internal
 */
export function getStoreValuesAssignment(
    entityType: Type<any>,
): RegisteredAssignmentEntityOptions | undefined {
    const registry = getStoreAssignmentEntities();
    if (registry.size !== valuesAssignmentCacheRegistrySize) {
        valuesAssignmentCache.clear();
        valuesAssignmentCacheRegistrySize = registry.size;
    }
    if (!valuesAssignmentCache.has(entityType)) {
        let found: RegisteredAssignmentEntityOptions | undefined;
        for (const options of registry.values()) {
            if (options.valuesOnly && extendsOrIs(entityType, options.entity())) {
                found = options;
                break;
            }
        }
        valuesAssignmentCache.set(entityType, found ?? null);
    }
    return valuesAssignmentCache.get(entityType) ?? undefined;
}

function extendsOrIs(type: Type<any>, base: Type<any>): boolean {
    return type === base || type.prototype instanceof base;
}

/**
 * Limits an entity whose Store rows only hold values (see {@link getStoreValuesAssignment}) to
 * those the Store reads: the global ones and its own, and of the Assets only the library ones. An
 * option group is also read where a Product which uses it is (see
 * {@link readableOptionGroupCondition}). An entity declared with `OwnedVia`, such as a ProductOption, is read
 * where the entity it follows is. Returns false for any other entity.
 */
function restrictToReadByOwner(
    qb: SelectQueryBuilder<any>,
    entityType: Type<any>,
    alias: string,
    storeId: ID,
): boolean {
    const assignment = getStoreValuesAssignment(entityType);
    if (!assignment) {
        return false;
    }
    let ownerEntity = entityType;
    let ownerAlias = alias;
    const ownedVia = getOwnedVia(entityType);
    if (ownedVia) {
        ownerEntity = ownedVia.entity();
        ownerAlias = `${alias}__owner`;
        qb.innerJoin(ownerEntity, ownerAlias, `${ownerAlias}.id = ${alias}.${ownedVia.relation}Id`);
    }
    const owners: EntityOwner[] = [{ kind: 'global' }, { kind: 'store', storeId }];
    if (extendsOrIs(ownerEntity, ProductOptionGroup)) {
        qb.andWhere(readableOptionGroupCondition(qb, ownerAlias, owners, storeId));
        return true;
    }
    applyOwnerFilter(qb, owners, ownerAlias);
    if (extendsOrIs(ownerEntity, Asset)) {
        // The system Assets, such as administrator avatars, are not part of any Store's catalog
        qb.andWhere(`${ownerAlias}.usage = :libraryAssetUsage`, { libraryAssetUsage: AssetUsage.LIBRARY });
    }
    return true;
}

/**
 * @description
 * Returns the condition that the ProductOptionGroup at `groupAlias` is readable: its owner is one
 * of `owners`, or, given a Store, a Product which uses it is a member of that Store, as a Store
 * which lists another Store's Product reads that Product's option groups. Its parameters are set
 * on the query. Soft-deleted Products count only with `includeSoftDeletedProducts`.
 *
 * @internal
 */
export function readableOptionGroupCondition(
    qb: SelectQueryBuilder<any>,
    groupAlias: string,
    owners: readonly EntityOwner[],
    storeId: ID | undefined,
    options: { includeSoftDeletedProducts?: boolean } = {},
): Brackets {
    const { condition, parameters } = buildOwnerCondition(groupAlias, owners);
    if (storeId == null) {
        return new Brackets(where => where.where(condition, parameters));
    }
    const productAlias = `${groupAlias}_rp`;
    const productGroupAlias = `${groupAlias}_rpg`;
    const productsQb = qb
        .subQuery()
        .select(`${productGroupAlias}.id`)
        .from(Product, productAlias)
        .innerJoin(`${productAlias}.optionGroups`, productGroupAlias);
    productsQb.andWhere(storeCatalogConditionOrThrow(productsQb, Product, productAlias, storeId, 'member'));
    if (!options.includeSoftDeletedProducts) {
        productsQb.andWhere(`${productAlias}.deletedAt IS NULL`);
    }
    const groupsOfReadableProducts = productsQb.getQuery();
    return new Brackets(where =>
        where.where(condition, parameters).orWhere(`${groupAlias}.id IN ${groupsOfReadableProducts}`),
    );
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
    // A Seller's APPROVED Listing makes the variant a member
    return storeCatalogConditionOrThrow(qb, ProductVariant, alias, storeId, 'member');
}

/**
 * Returns the ids of the Stores of which each of the entities is a member (`member`), or a member
 * without needing a row (`implicit`), keyed by entity id. Limited to the given Stores, if any.
 *
 * The Stores come from simple queries, rather than from testing every Store against
 * {@link storeCatalogCondition}: the Stores of the entities' rows and of the Sellers' `APPROVED`
 * Listings (for `member`), their owner Stores, and, for global entities, the Stores whose
 * `globalCatalog` is `ALL_EXCEPT`. Together they are the
 * members that `buildCondition()` describes. The e2e suite `store-global-catalog` checks that the
 * two agree for a row, the owner Store without a row, and a global entity without a row in an
 * `ALL_EXCEPT` and in an `ONLY` Store. The `marketplace` suite checks a Seller's `APPROVED` Listing.
 *
 * @internal Injectables use `StoreAssignmentService.getStoreIdsOfMembers()`.
 */
export async function getStoreIdsOf(
    manager: EntityManager,
    entityType: Type<any>,
    entityIds: ID[],
    condition: 'member' | 'implicit',
    storeIds?: ID[],
    { sellerOffers = true }: StoreMembershipOptions = {},
): Promise<Map<string, string[]>> {
    const result = new Map<string, Set<string>>(entityIds.map(id => [String(id), new Set<string>()]));
    const assignment = getStoreCatalogAssignment(entityType);
    if (!assignment || !entityIds.length || storeIds?.length === 0) {
        return new Map();
    }
    const inStores = (id: ID | null | undefined) =>
        id != null && (!storeIds || storeIds.some(storeId => String(storeId) === String(id)));
    const add = (entityId: ID, storeId: ID) => result.get(String(entityId))?.add(String(storeId));

    const idChunkSize = 500;
    const storeIdChunks: Array<ID[] | undefined> = storeIds ? chunkIds(storeIds, idChunkSize) : [undefined];

    if (condition === 'member') {
        const rowFilter = Object.fromEntries(Object.keys(assignment.rowFilter).map(key => [key, IsNull()]));
        for (const entityIdChunk of chunkIds(entityIds, idChunkSize)) {
            for (const storeIdChunk of storeIdChunks) {
                const rows: Array<Record<string, ID>> = await manager.getRepository(assignment.target).find({
                    where: {
                        [assignment.entityIdProperty]: In(entityIdChunk),
                        ...(storeIdChunk ? { storeId: In(storeIdChunk) } : {}),
                        ...rowFilter,
                    },
                    select: { [assignment.entityIdProperty]: true, storeId: true } as any,
                });
                for (const row of rows) {
                    add(row[assignment.entityIdProperty], row.storeId);
                }
            }
            const offers = sellerOffers
                ? await getSellerOfferStores(manager, assignment, entityIdChunk, storeIdChunks)
                : [];
            for (const offer of offers) {
                add(offer.entityId, offer.storeId);
            }
        }
    }
    const entities = await getOwners(manager, entityType, assignment, entityIds, idChunkSize);
    const global = entities.filter(e => e.ownerStoreId == null && e.ownerSellerId == null);
    for (const entity of entities) {
        if (inStores(entity.ownerStoreId)) {
            add(entity.id, entity.ownerStoreId as ID);
        }
    }
    if (global.length) {
        const allStores: Array<{ id: ID }> = [];
        for (const storeIdChunk of storeIdChunks) {
            allStores.push(
                ...(await manager.getRepository(Store).find({
                    where: {
                        globalCatalog: AssortmentMode.ALL_EXCEPT,
                        ...(storeIdChunk ? { id: In(storeIdChunk) } : {}),
                    },
                    select: { id: true },
                })),
            );
        }
        for (const entity of global) {
            for (const store of allStores) {
                add(entity.id, store.id);
            }
        }
    }
    return new Map([...result].map(([id, set]) => [id, [...set]]));
}

function chunkIds(ids: ID[], size: number): ID[][] {
    const chunks: ID[][] = [];
    for (let i = 0; i < ids.length; i += size) {
        chunks.push(ids.slice(i, i + size));
    }
    return chunks;
}

/**
 * The Stores in which a Seller has an `APPROVED` Listing of each entity: of the ProductVariant, or
 * of a variant of the Product. Empty for other entities.
 */
async function getSellerOfferStores(
    manager: EntityManager,
    assignment: StoreCatalogAssignment,
    entityIds: ID[],
    storeIdChunks: Array<ID[] | undefined>,
): Promise<Array<{ entityId: ID; storeId: ID }>> {
    if (!assignment.sellerOffers) {
        return [];
    }
    const results: Array<{ entityId: ID; storeId: ID }> = [];
    for (const storeIds of storeIdChunks) {
        const qb = manager
            .getRepository(Listing)
            .createQueryBuilder('listing')
            .select('listing.storeId', 'storeId')
            .where('listing.sellerId IS NOT NULL')
            .andWhere('listing.status = :approved', { approved: ListingStatus.APPROVED });
        if (assignment.sellerOffers === 'variant') {
            qb.addSelect('listing.productVariantId', 'entityId').andWhere(
                'listing.productVariantId IN (:...entityIds)',
                { entityIds },
            );
        } else {
            qb.innerJoin(ProductVariant, 'variant', 'variant.id = listing.productVariantId')
                .addSelect('variant.productId', 'entityId')
                .andWhere('variant.productId IN (:...entityIds)', { entityIds })
                .andWhere('variant.deletedAt IS NULL');
        }
        if (storeIds) {
            qb.andWhere('listing.storeId IN (:...storeIds)', { storeIds });
        }
        results.push(...(await qb.getRawMany()));
    }
    return results;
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
    chunkSize: number,
): Promise<Array<{ id: ID; ownerStoreId: ID | null; ownerSellerId: ID | null }>> {
    const results: Array<{ id: ID; ownerStoreId: ID | null; ownerSellerId: ID | null }> = [];
    for (const idChunk of chunkIds(entityIds, chunkSize)) {
        if (!assignment.ownerVia) {
            results.push(
                ...(await manager.getRepository(entityType).find({
                    where: { id: In(idChunk) },
                    select: { id: true, ownerStoreId: true, ownerSellerId: true },
                    loadEagerRelations: false,
                })),
            );
        } else {
            results.push(
                ...(await manager
                    .getRepository(entityType)
                    .createQueryBuilder('entity')
                    .innerJoin(
                        assignment.ownerVia.entity,
                        'owner',
                        `owner.id = entity.${assignment.ownerVia.idProperty}`,
                    )
                    .select('entity.id', 'id')
                    .addSelect('owner.ownerStoreId', 'ownerStoreId')
                    .addSelect('owner.ownerSellerId', 'ownerSellerId')
                    .where('entity.id IN (:...entityIds)', { entityIds: idChunk })
                    .getRawMany()),
            );
        }
    }
    return results;
}

/**
 * Builds the condition for the Store given as an SQL expression: a parameter, or a column of the
 * query such as `store.id`. When the Store's `globalCatalog` is given, the condition uses it
 * rather than reading the Store's row, so that an `ONLY` Store's condition has no branch for the
 * global entities.
 */
function buildCondition(
    qb: SelectQueryBuilder<any>,
    assignment: StoreCatalogAssignment,
    alias: string,
    storeRef: string,
    condition: ConditionKind,
    n: number,
    globalCatalog?: AssortmentMode,
): string {
    const allParam = `storeCatalog${n}All`;
    const enabledParam = `storeCatalog${n}Enabled`;
    qb.setParameter(allParam, AssortmentMode.ALL_EXCEPT);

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
    const storeIsAll = () =>
        `EXISTS ${qb
            .subQuery()
            .select('1')
            .from(Store, storeAlias)
            .where(`${storeAlias}.id = ${storeRef}`)
            .andWhere(`${storeAlias}.globalCatalog = :${allParam}`)
            .getQuery()}`;
    const ownedBy = (ownerAlias: string) => {
        const own = `${ownerAlias}.ownerStoreId = ${storeRef}`;
        if (globalCatalog === AssortmentMode.ONLY) {
            return own;
        }
        const global = `${ownerAlias}.ownerStoreId IS NULL AND ${ownerAlias}.ownerSellerId IS NULL`;
        return globalCatalog === AssortmentMode.ALL_EXCEPT
            ? `${own} OR (${global})`
            : `${own} OR (${global} AND ${storeIsAll()})`;
    };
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

    const listed = `(${row(true)} OR (NOT ${row(false)} AND (${implicitMember})))`;
    const sellerOffer = sellerOfferCondition(qb, assignment, alias, storeRef, n);
    switch (condition) {
        case 'implicit':
            return `(${implicitMember})`;
        case 'member':
            return `(${row(false)} OR ${implicitMember}${sellerOffer ? ` OR ${sellerOffer}` : ''})`;
        case 'listed':
            return listed;
        case 'offered':
            return sellerOffer ? `(${listed} OR ${sellerOffer})` : listed;
        case 'sellerOffered':
            return sellerOffer ?? '1 = 0';
    }
}

/**
 * A condition that a Seller sells the entity at `alias` in the Store: a Seller's `APPROVED`
 * Listing of the ProductVariant, or of a variant of the Product. Undefined for other entities.
 */
function sellerOfferCondition(
    qb: SelectQueryBuilder<any>,
    assignment: StoreCatalogAssignment,
    alias: string,
    storeRef: string,
    n: number,
): string | undefined {
    if (!assignment.sellerOffers) {
        return;
    }
    const listingAlias = `${alias}__sellerListing${n}`;
    const approvedParam = `storeCatalog${n}Approved`;
    qb.setParameter(approvedParam, ListingStatus.APPROVED);
    const sub = qb.subQuery().select('1').from(Listing, listingAlias);
    if (assignment.sellerOffers === 'variant') {
        sub.where(`${listingAlias}.productVariantId = ${alias}.id`);
    } else {
        const variantAlias = `${alias}__sellerVariant${n}`;
        sub.innerJoin(ProductVariant, variantAlias, `${variantAlias}.id = ${listingAlias}.productVariantId`)
            .where(`${variantAlias}.productId = ${alias}.id`)
            .andWhere(`${variantAlias}.deletedAt IS NULL`);
    }
    sub.andWhere(`${listingAlias}.storeId = ${storeRef}`)
        .andWhere(`${listingAlias}.sellerId IS NOT NULL`)
        .andWhere(`${listingAlias}.status = :${approvedParam}`);
    return `EXISTS ${sub.getQuery()}`;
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
    root.setParameter(`storeCatalog${n}All`, AssortmentMode.ALL_EXCEPT);
    return n;
}
