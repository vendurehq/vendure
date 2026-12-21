import { Owner, OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { sellerReadsGlobalRows } from '../../../connection/seller-read-scope';
import { EntityOwner } from '../../../connection/types';

/**
 * @description
 * The owner columns of an {@link Owned} entity: the column form of an {@link EntityOwner}, which an
 * entity is created or updated with. {@link getOwnerOf} and {@link toOwnerColumns} convert between
 * the two.
 *
 * @internal
 */
export type OwnerColumnValues = Pick<Owned, 'ownerStoreId' | 'ownerSellerId'>;

/**
 * @description
 * The owner of an entity, from its owner columns. The check constraint of the owner columns allows
 * at most one of them to be set; both null is the global owner.
 *
 * @internal
 */
export function getOwnerOf(columns: OwnerColumnValues): EntityOwner {
    if (columns.ownerSellerId != null) {
        return { kind: 'seller', sellerId: columns.ownerSellerId };
    }
    return columns.ownerStoreId != null
        ? { kind: 'store', storeId: columns.ownerStoreId }
        : { kind: 'global' };
}

/**
 * @description
 * The owner columns of an entity with the given owner.
 *
 * @internal
 */
export function toOwnerColumns(owner: EntityOwner): OwnerColumnValues {
    return {
        ownerStoreId: owner.kind === 'store' ? owner.storeId : null,
        ownerSellerId: owner.kind === 'seller' ? owner.sellerId : null,
    };
}

/**
 * @description
 * True if both are the same owner: both global, the same Store, or the same Seller.
 *
 * @internal
 */
export function isSameOwner(a: EntityOwner, b: EntityOwner): boolean {
    if (a.kind === 'store' && b.kind === 'store') {
        return idsAreEqual(a.storeId, b.storeId);
    }
    if (a.kind === 'seller' && b.kind === 'seller') {
        return idsAreEqual(a.sellerId, b.sellerId);
    }
    return a.kind === 'global' && b.kind === 'global';
}

/**
 * @description
 * The owner as the Admin API `Owner` type returns it. The GraphQL `OwnerKind` spells the kind in
 * upper case.
 *
 * @internal
 */
export function toGraphQLOwner(owner: EntityOwner): Owner {
    return {
        kind: toOwnerKind(owner.kind),
        storeId: owner.kind === 'store' ? owner.storeId : undefined,
        sellerId: owner.kind === 'seller' ? owner.sellerId : undefined,
    };
}

const OWNER_KINDS: Record<EntityOwner['kind'], OwnerKind> = {
    global: OwnerKind.GLOBAL,
    store: OwnerKind.STORE,
    seller: OwnerKind.SELLER,
};

/**
 * @description
 * The GraphQL `OwnerKind` of an owner kind.
 *
 * @internal
 */
export function toOwnerKind(kind: EntityOwner['kind']): OwnerKind {
    return OWNER_KINDS[kind];
}

/**
 * @description
 * The owner kind of a GraphQL `OwnerKind`.
 *
 * @internal
 */
export function fromOwnerKind(kind: OwnerKind): EntityOwner['kind'] {
    return kind === OwnerKind.SELLER ? 'seller' : kind === OwnerKind.STORE ? 'store' : 'global';
}

/**
 * True if the context reads the entities of every owner: a global context on the Admin API. A Shop
 * API request is always in a Store, so it does not.
 */
export function readsEveryOwner(ctx: RequestContext): boolean {
    return ctx.isGlobal && ctx.apiType !== 'shop';
}

/**
 * @description
 * The owners whose entities can be read in the context: every owner in a global Admin API context
 * (`undefined`, so no owner filter is applied), only the Seller in a Seller context, also one with
 * a Store, and otherwise the global entities and those of the context's Store, if it has one.
 *
 * @internal
 */
export function getReadableOwners(ctx: RequestContext): EntityOwner[] | undefined {
    if (readsEveryOwner(ctx)) {
        return undefined;
    }
    // The kind of context decides: a Seller context reads its own rows, and a Store it names
    // does not add that Store's
    if (ctx.isSellerContext) {
        return [{ kind: 'seller', sellerId: ctx.sellerId }];
    }
    const storeId = ctx.store?.id;
    return storeId == null ? [{ kind: 'global' }] : [{ kind: 'global' }, { kind: 'store', storeId }];
}

/**
 * @description
 * The owner of an entity created in the context, when no owner is given: the Seller in a Seller
 * context, also one with a Store, global in a global context, and the context's Store otherwise.
 *
 * @internal
 */
export function getDefaultCreateOwner(ctx: RequestContext): OwnerColumnValues {
    if (ctx.isSellerContext) {
        // A caller without resolveCreateOwner() must create only types a Seller may own, as the
        // FastImporterService does with its Products and ProductOptionGroups
        return { ownerStoreId: null, ownerSellerId: ctx.sellerId };
    }
    return {
        ownerStoreId: ctx.isGlobal ? null : ctx.storeId,
        ownerSellerId: null,
    };
}

/**
 * @description
 * True if the entity can be read in the context, as {@link getReadableOwners} defines it. A Seller
 * context also reads the global Facets and FacetValues (see `restrictToSellerRows()`).
 *
 * @internal
 */
export function isReadableOwned(ctx: RequestContext, entity: Owned): boolean {
    if (readsEveryOwner(ctx)) {
        return true;
    }
    if (ctx.isSellerContext) {
        if (entity.ownerSellerId != null) {
            return idsAreEqual(entity.ownerSellerId, ctx.sellerId);
        }
        return entity.ownerStoreId == null && sellerReadsGlobalRows(entity);
    }
    return isVisibleInStore(entity, ctx.store?.id);
}

/**
 * @description
 * The entity if it can be read in the context, and `undefined` otherwise. For example, a featured
 * Asset owned by another Store is not returned.
 *
 * @internal
 */
export function readableOrUndefined<T extends Owned>(
    ctx: RequestContext,
    entity: T | null | undefined,
): T | undefined {
    return entity && isReadableOwned(ctx, entity) ? entity : undefined;
}

/**
 * @description
 * True if the entity can be seen in the given Store: it is global, or owned by that Store. A
 * Seller-owned entity is not, and nothing but a global entity is visible without a Store. For
 * example, the search index builds the rows of each Store with this, as that Store's shop sees them.
 *
 * @internal
 */
export function isVisibleInStore(entity: Owned, storeId: ID | null | undefined): boolean {
    if (entity.ownerSellerId != null) {
        return false;
    }
    if (entity.ownerStoreId == null) {
        return true;
    }
    return storeId != null && idsAreEqual(entity.ownerStoreId, storeId);
}

/**
 * @description
 * The FacetValues of an entity which the context does not see: those owned by another Store, and,
 * in a Seller context, those of every Store. An input which sets an entity's FacetValues lists
 * only the ones the context sees, so these are kept.
 *
 * @internal
 */
export function getFacetValuesHiddenFromContext<T extends Owned>(ctx: RequestContext, facetValues: T[]): T[] {
    return facetValues.filter(fv => !isReadableOwned(ctx, fv));
}

/**
 * @description
 * True if the entity is owned globally, or by the owner of the other entity. For example, a
 * Product uses global option groups or those of its own owner.
 *
 * @internal
 */
export function isOwnedBySameOwnerOrGlobal(entity: Owned, other: Owned): boolean {
    const owner = getOwnerOf(entity);
    return owner.kind === 'global' || isSameOwner(owner, getOwnerOf(other));
}

/**
 * @description
 * The Store id which a read in the context passes to the Store-scoped helpers of the
 * {@link TransactionalConnection} and the {@link ListQueryBuilder}: `ctx.storeId`, which throws
 * without a Store. A Seller context gets its Store, or none when it names no Store: those helpers
 * read only the Seller's own rows whatever id they get. Outside a Seller context this function
 * itself throws, as `ctx.storeId` does, so a missing id never reaches those helpers. So no read in
 * a Seller context falls back to another Store.
 *
 * @internal
 */
export function getStoreIdOfRead(ctx: RequestContext): ID | undefined {
    return ctx.isSellerContext ? ctx.store?.id : ctx.storeId;
}

/**
 * @description
 * The Store whose catalog a read of Products, ProductVariants or Collections is limited to: the
 * context's Store, as {@link getStoreIdOfRead} gives it. A global Admin API context without a
 * Store, as with several Stores, gets none, and reads the catalog of every Store and Seller. So
 * pass it only to helpers which take a missing id as no Store filter: `getEntityOrThrow()`, the
 * ListQueryBuilder, and {@link findInCatalogOfRead}.
 *
 * @internal
 */
export function getCatalogStoreIdOfRead(ctx: RequestContext): ID | undefined {
    return readsEveryOwner(ctx) && ctx.store == null ? undefined : getStoreIdOfRead(ctx);
}
