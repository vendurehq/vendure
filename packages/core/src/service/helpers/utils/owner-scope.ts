import { OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { EntityOwner } from '../../../connection/types';

/**
 * The owner columns of an {@link Owned} entity.
 */
export interface OwnerColumnValues {
    ownerStoreId: ID | null;
    ownerSellerId: ID | null;
}

/**
 * True if the context reads the entities of every owner: a global context on the Admin API.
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
    if (ctx.isSellerContext) {
        return [{ kind: 'seller', sellerId: ctx.sellerId }];
    }
    const storeId = ctx.store?.id;
    return storeId == null ? [{ kind: 'global' }] : [{ kind: 'global' }, { kind: 'store', storeId }];
}

/**
 * @description
 * The owner of an entity created in the context, when no owner is given: the Seller in a Seller
 * context, global in a global context, and the context's Store otherwise.
 *
 * @internal
 */
export function getDefaultCreateOwner(ctx: RequestContext): OwnerColumnValues {
    if (ctx.isSellerContext) {
        return { ownerStoreId: null, ownerSellerId: ctx.sellerId };
    }
    return {
        ownerStoreId: ctx.isGlobal ? null : ctx.storeId,
        ownerSellerId: null,
    };
}

/**
 * @description
 * True if the entity's base data may be edited in the context without a global permission: in a
 * global context, or when the context's Store owns the entity. A Seller context edits only its
 * Seller's own entities.
 *
 * @internal
 */
export function canEditOwned(ctx: RequestContext, entity: Owned): boolean {
    if (ctx.isSellerContext) {
        return entity.ownerSellerId != null && idsAreEqual(entity.ownerSellerId, ctx.sellerId);
    }
    if (ctx.isGlobal) {
        return true;
    }
    return (
        entity.ownerSellerId == null &&
        entity.ownerStoreId != null &&
        idsAreEqual(entity.ownerStoreId, ctx.storeId)
    );
}

/**
 * @description
 * The owner of an entity as the Admin API `Owner` type returns it.
 *
 * @internal
 */
export function toOwnerResult(entity: Owned): { kind: OwnerKind; storeId: ID | null; sellerId: ID | null } {
    if (entity.ownerSellerId != null) {
        return { kind: OwnerKind.SELLER, storeId: null, sellerId: entity.ownerSellerId };
    }
    return entity.ownerStoreId != null
        ? { kind: OwnerKind.STORE, storeId: entity.ownerStoreId, sellerId: null }
        : { kind: OwnerKind.GLOBAL, storeId: null, sellerId: null };
}

/**
 * @description
 * True if the entity can be read in the context, as {@link getReadableOwners} defines it.
 *
 * @internal
 */
export function isReadableOwned(ctx: RequestContext, entity: Owned): boolean {
    if (readsEveryOwner(ctx)) {
        return true;
    }
    if (ctx.isSellerContext) {
        return entity.ownerSellerId != null && idsAreEqual(entity.ownerSellerId, ctx.sellerId);
    }
    return isVisibleInStore(entity, ctx.store?.id);
}

/**
 * @description
 * The entity if it can be read in the context, and `undefined` otherwise.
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
 * True if the entity can be seen in the given Store: it is global, or owned by that Store.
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
 * The FacetValues of an entity which the context does not see (those owned by another Store).
 * An input which sets an entity's FacetValues lists only the ones the context sees, so these are kept.
 *
 * @internal
 */
export function getFacetValuesHiddenFromContext<T extends Owned>(ctx: RequestContext, facetValues: T[]): T[] {
    return facetValues.filter(fv => !isReadableOwned(ctx, fv));
}

/**
 * @description
 * True if the entity is owned globally, or by the owner of the other entity.
 *
 * @internal
 */
export function isOwnedBySameOwnerOrGlobal(entity: Owned, other: Owned): boolean {
    if (entity.ownerStoreId == null && entity.ownerSellerId == null) {
        return true;
    }
    const sameId = (a: ID | null, b: ID | null) => (a == null ? b == null : b != null && idsAreEqual(a, b));
    return (
        sameId(entity.ownerStoreId, other.ownerStoreId) && sameId(entity.ownerSellerId, other.ownerSellerId)
    );
}

/**
 * The Store of the context. Throws when the context has no Store.
 *
 * @internal
 */
export function getStoreIdOfContext(ctx: RequestContext): ID {
    return ctx.storeId;
}

/**
 * @description
 * The Store id which a read in the context passes to Store-scoped helpers: `ctx.storeId`, which
 * throws without a Store. A Seller context or a global non-Shop context gets its Store, or none
 * when it names no Store.
 *
 * @internal
 */
export function getStoreIdOfRead(ctx: RequestContext): ID | undefined {
    return ctx.isSellerContext || (ctx.isGlobal && ctx.apiType !== 'shop') ? ctx.store?.id : ctx.storeId;
}

/**
 * @description
 * True if both have the same owner.
 *
 * @internal
 */
export function hasSameOwner(a: OwnerColumnValues, b: OwnerColumnValues): boolean {
    const same = (x: ID | null, y: ID | null) => (x == null ? y == null : y != null && idsAreEqual(x, y));
    return same(a.ownerStoreId, b.ownerStoreId) && same(a.ownerSellerId, b.ownerSellerId);
}
