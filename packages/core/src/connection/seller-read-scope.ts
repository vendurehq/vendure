import { ID } from '@vendure/common/lib/shared-types';
import { EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { RelationMetadata } from 'typeorm/metadata/RelationMetadata';

import type { RequestContext } from '../api/common/request-context';
import { Seller } from '../entity/seller/seller.entity';

/**
 * @description
 * How the rows of an entity type belong to a Seller, which decides what a Seller context reads:
 *
 * - `owned`: an {@link Owned} entity, the Seller's when `ownerSellerId` is the Seller.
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
    | { kind: 'owned' }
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

function computeSellerReadShape(metadata: EntityMetadata): SellerReadShape {
    if (metadata.inheritanceTree.includes(Seller)) {
        return { kind: 'seller' };
    }
    if (metadata.findColumnsWithPropertyPath('ownerSellerId').length) {
        return { kind: 'owned' };
    }
    if (metadata.findColumnsWithPropertyPath('sellerId').length) {
        return {
            kind: 'sellerRecord',
            hasStoreId: metadata.findColumnsWithPropertyPath('storeId').length > 0,
        };
    }
    // A child which cannot exist without its Owned parent, such as a ProductVariant
    for (const relation of metadata.manyToOneRelations) {
        const foreignKey = `${relation.propertyName}Id`;
        if (
            !relation.isNullable &&
            relation.inverseEntityMetadata.findColumnsWithPropertyPath('ownerSellerId').length &&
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
 * the rows it owns, the children of those, and its records, which a context with a Store reads in
 * that Store only. An entity type with no rows of a Seller matches nothing. Returns false in that
 * case, so a caller may skip the query.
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
            qb.andWhere(`${alias}.ownerSellerId = :${sellerParam}`, { [sellerParam]: sellerId });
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

/**
 * @description
 * True if the loaded entity is a row of the context's Seller, as {@link restrictToSellerRows}
 * reads them, for an entity with the owner or Seller columns loaded. An `ownedVia` child needs its
 * parent loaded on the relation.
 *
 * @internal
 */
export function isSellerRow(ctx: RequestContext, metadata: EntityMetadata, entity: ObjectLiteral): boolean {
    const shape = getSellerReadShape(metadata);
    const same = (id: ID | null | undefined) => id != null && String(id) === String(ctx.sellerId);
    switch (shape.kind) {
        case 'seller':
            return same(entity.id);
        case 'owned':
            return same(entity.ownerSellerId);
        case 'ownedVia':
            return same(entity[shape.relation.propertyName]?.ownerSellerId);
        case 'sellerRecord':
            return (
                same(entity.sellerId) &&
                (!shape.hasStoreId ||
                    ctx.store?.id == null ||
                    entity.storeId == null ||
                    String(entity.storeId) === String(ctx.store.id))
            );
        case 'none':
            return false;
    }
}
