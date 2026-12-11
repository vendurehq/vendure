import { ID } from '@vendure/common/lib/shared-types';
import { EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { RelationMetadata } from 'typeorm/metadata/RelationMetadata';

import type { RequestContext } from '../api/common/request-context';
import { Seller } from '../entity/seller/seller.entity';

/**
 * @description
 * How the rows of an entity type belong to a Seller, which decides what a Seller context reads:
 *
 * - `owned`: an {@link Owned} entity, the Seller's when `ownerSellerId` is the Seller. With
 *   `includesGlobal`, a Seller also reads the global rows, as it reads the platform's Facets and
 *   FacetValues to use them on its own Products.
 * - `ownedVia`: a child of an Owned entity, such as a ProductVariant of its Product.
 * - `sellerRecord`: a row with a `sellerId` column, such as an Order or a Listing of the Seller.
 *   A context with a Store reads only those in that Store, or in none, when the row has a
 *   `storeId`.
 * - `seller`: the Seller itself.
 * - `none`: an entity type with no rows of a Seller.
 *
 * @internal
 */
export type SellerReadShape =
    | { kind: 'owned'; includesGlobal: boolean }
    | { kind: 'ownedVia'; relation: RelationMetadata; foreignKey: string }
    | { kind: 'sellerRecord'; hasStoreId: boolean }
    | { kind: 'seller' }
    | { kind: 'none' };

const shapeCache = new WeakMap<EntityMetadata, SellerReadShape>();

/**
 * @description
 * The {@link SellerReadShape} of an entity type, cached per metadata.
 *
 * @internal
 */
export function getSellerReadShape(metadata: EntityMetadata): SellerReadShape {
    const cached = shapeCache.get(metadata);
    if (cached) {
        return cached;
    }
    const shape = computeSellerReadShape(metadata);
    shapeCache.set(metadata, shape);
    return shape;
}

/**
 * The children of an Owned entity which are the rows of their parent's Seller, by entity name, with
 * the relation to the parent. Names, so that this module imports no entity besides the Seller.
 */
const SELLER_ROW_PARENTS: Readonly<Record<string, string>> = {
    ProductVariant: 'product',
    ProductOption: 'group',
};

/**
 * The Owned entity types whose global rows a Seller reads, by entity name, as `SELLER_ROW_PARENTS`
 * lists its types. They are the platform's taxonomy, which a Seller uses on its own Products. A
 * Seller owns no Facets.
 */
const SELLER_READS_GLOBAL_ROWS: ReadonlySet<string> = new Set(['Facet', 'FacetValue']);

/**
 * @description
 * True if a Seller context reads the global rows of the entity's type, as well as its own: those
 * of Facets and FacetValues.
 *
 * @internal
 */
export function sellerReadsGlobalRows(entity: object): boolean {
    for (
        let prototype = Object.getPrototypeOf(entity);
        prototype && prototype !== Object.prototype;
        prototype = Object.getPrototypeOf(prototype)
    ) {
        if (SELLER_READS_GLOBAL_ROWS.has(prototype.constructor.name)) {
            return true;
        }
    }
    return false;
}

function getSellerRowParentProperty(metadata: EntityMetadata): string | undefined {
    for (const target of metadata.inheritanceTree) {
        const property = SELLER_ROW_PARENTS[target.name];
        if (property) {
            return property;
        }
    }
    return undefined;
}

function computeSellerReadShape(metadata: EntityMetadata): SellerReadShape {
    if (metadata.inheritanceTree.includes(Seller)) {
        return { kind: 'seller' };
    }
    if (metadata.findColumnsWithPropertyPath('ownerSellerId').length) {
        return {
            kind: 'owned',
            includesGlobal: metadata.inheritanceTree.some(target =>
                SELLER_READS_GLOBAL_ROWS.has(target.name),
            ),
        };
    }
    if (metadata.findColumnsWithPropertyPath('sellerId').length) {
        return {
            kind: 'sellerRecord',
            hasStoreId: metadata.findColumnsWithPropertyPath('storeId').length > 0,
        };
    }
    // A child which belongs to its Owned parent, such as a ProductVariant. Listed by name rather than
    // read from the schema: such a relation is nullable, as a ProductVariant's product is, and a
    // nullable relation to an Owned entity does not make a row the owner's, as a featured Asset does not.
    const parentProperty = getSellerRowParentProperty(metadata);
    if (parentProperty) {
        const relation = metadata.manyToOneRelations.find(r => r.propertyName === parentProperty);
        const foreignKey = `${parentProperty}Id`;
        if (
            relation?.inverseEntityMetadata.findColumnsWithPropertyPath('ownerSellerId').length &&
            metadata.findColumnsWithPropertyPath(foreignKey).length
        ) {
            return { kind: 'ownedVia', relation, foreignKey };
        }
    }
    return { kind: 'none' };
}

/**
 * @description
 * True if the context reads only the rows of its Seller: a Seller context. The Store-scoped
 * helpers of the {@link TransactionalConnection} and the {@link ListQueryBuilder} then limit their
 * reads with {@link restrictToSellerRows} instead of the Store or Channel they are given.
 *
 * @internal
 */
export function readsSellerRowsOnly(ctx: RequestContext | undefined): boolean {
    return !!ctx?.isSellerContext;
}

/**
 * @description
 * Limits the query to the rows of the context's Seller, as {@link SellerReadShape} defines them:
 * the rows it owns (and the global Facets and FacetValues), the children of those, and its
 * records, which a context with a Store reads in that Store only. An entity type with no rows of a
 * Seller matches nothing. Returns false in that case, so a caller may skip the query.
 *
 * @internal
 */
export function restrictToSellerRows<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    ctx: RequestContext,
    alias: string = qb.alias,
): boolean {
    const metadata = qb.connection.getMetadata(qb.expressionMap.findAliasByName(alias).target);
    const shape = getSellerReadShape(metadata);
    const sellerParam = `${alias}__readSellerId`;
    const sellerId: ID = ctx.sellerId;
    switch (shape.kind) {
        case 'seller':
            qb.andWhere(`${alias}.id = :${sellerParam}`, { [sellerParam]: sellerId });
            return true;
        case 'owned':
            qb.andWhere(
                shape.includesGlobal
                    ? `(${alias}.ownerSellerId = :${sellerParam} OR (${alias}.ownerSellerId IS NULL AND ${alias}.ownerStoreId IS NULL))`
                    : `${alias}.ownerSellerId = :${sellerParam}`,
                { [sellerParam]: sellerId },
            );
            return true;
        case 'ownedVia': {
            const parentAlias = `${alias}__sellerParent`;
            const subQuery = qb
                .subQuery()
                .select('1')
                .from(shape.relation.inverseEntityMetadata.target, parentAlias)
                .where(`${parentAlias}.id = ${alias}.${shape.foreignKey}`)
                .andWhere(`${parentAlias}.ownerSellerId = :${sellerParam}`)
                .getQuery();
            qb.andWhere(`EXISTS ${subQuery}`, { [sellerParam]: sellerId });
            return true;
        }
        case 'sellerRecord': {
            qb.andWhere(`${alias}.sellerId = :${sellerParam}`, { [sellerParam]: sellerId });
            const storeId = ctx.store?.id;
            if (shape.hasStoreId && storeId != null) {
                const storeParam = `${alias}__readStoreId`;
                // A row without a Store, such as a role assignment for the Seller, is in every Store
                qb.andWhere(`(${alias}.storeId IS NULL OR ${alias}.storeId = :${storeParam})`, {
                    [storeParam]: storeId,
                });
            }
            return true;
        }
        case 'none':
            qb.andWhere('1 = 0');
            return false;
    }
}
