import { OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { sellerReadsGlobalRows } from '../../../connection/seller-read-scope';
import { EntityOwner } from '../../../connection/types';

/**
 * The owner columns of an {@link Owned} entity.
 */
export interface OwnerColumnValues {
    ownerStoreId: ID | null;
    ownerSellerId: ID | null;
}

/**
 * True if the context reads the entities of every owner: a global context on the Admin API. A Shop
 * API request in the default Channel is the default Store's shop, so it does not.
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
    if (entity.ownerStoreId == null && entity.ownerSellerId == null) {
        return true;
    }
    const sameId = (a: ID | null, b: ID | null) => (a == null ? b == null : b != null && idsAreEqual(a, b));
    return (
        sameId(entity.ownerStoreId, other.ownerStoreId) && sameId(entity.ownerSellerId, other.ownerSellerId)
    );
}

/**
 * The Store of the context. A context without one has the Store of its Channel.
 *
 * @internal
 */
export function getStoreIdOfContext(ctx: RequestContext): ID {
    // TODO(v4-channels P11-2): every context which needs a Store has one once Channel goes.
    return ctx.store?.id ?? getStoreIdOfChannel(ctx.channelId);
}

/**
 * @description
 * The id of the Store of a Channel, which is the Channel's own id while a Store has the id of its Channel.
 *
 * @internal
 */
export function getStoreIdOfChannel(channelId: ID): ID {
    // TODO(v4-channels P11-2): relies on a Store having the id of its Channel.
    return channelId;
}

/**
 * @description
 * The `channelId` an Admin API read of a Store- or Seller-owned entity is limited to: none in a
 * global context, which also reads the rows of Sellers, assigned to no Channel. A Seller context
 * may get none either, so a caller tells a global read by {@link readsEveryOwner}, not by a
 * missing id (see {@link getStoreIdOfRead}).
 *
 * @internal
 */
export function getAdminReadChannelId(ctx: RequestContext): ID | undefined {
    // TODO(v4-channels P11-2): the Channel shim goes; reads are then limited by owner only.
    return readsEveryOwner(ctx) ? undefined : getStoreIdOfRead(ctx);
}

/**
 * @description
 * The Store id which a read in the context passes to the Store-scoped helpers of the
 * {@link TransactionalConnection} and the {@link ListQueryBuilder}: `ctx.storeId`, which throws
 * without a Store. A Seller context gets its Store, or none when it names no Store: those helpers
 * read only the Seller's own rows whatever id they get. Outside a Seller context this function
 * itself throws, as `ctx.storeId` does, so a missing id never reaches those helpers. So no read in
 * a Seller context falls back to the default Store.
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

/**
 * @description
 * The Channels an entity with a Store or Seller owner is assigned to while Channel exists: the
 * owning Store's, and none for a Seller.
 *
 * @internal
 */
export function getOwnerChannelIds(owner: OwnerColumnValues): ID[] {
    // TODO(v4-channels P11-2): relies on a Store having the id of its Channel.
    return owner.ownerStoreId != null ? [owner.ownerStoreId] : [];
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
