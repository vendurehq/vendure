import { Owner, OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { EntityClass, sellerReadsGlobalRows } from '../../../connection/scope/seller-read-scope';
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
 * @example
 * ```ts
 * const owner = getOwnerOf(product); // { kind: 'store', storeId: 1 }
 * ```
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export function getOwnerOf(columns: Pick<Owned, 'ownerStoreId' | 'ownerSellerId'>): EntityOwner {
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
    switch (owner.kind) {
        case 'global':
            return { ownerStoreId: null, ownerSellerId: null };
        case 'store':
            return { ownerStoreId: owner.storeId, ownerSellerId: null };
        case 'seller':
            return { ownerStoreId: null, ownerSellerId: owner.sellerId };
        default:
            // An untyped caller, such as a JavaScript config, must not get a global owner by mistake
            throw new InternalServerError(
                `Unknown owner kind "${String((owner as { kind?: unknown }).kind)}"`,
            );
    }
}

/**
 * @description
 * True if both are the same owner: both global, the same Store, or the same Seller.
 *
 * @docsCategory data-access
 * @since 4.0.0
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
 * @description
 * What a read in a context sees, on the owner and Store axes. The pool axis is read with
 * `getReadPoolId()`, as it can need a query.
 *
 * @internal
 */
export interface ReadScope {
    /**
     * True if the read sees the rows of every Store, owner and pool: a global context on the Admin
     * API. A Shop API request is always in a Store, so it does not.
     */
    readonly readsEverything: boolean;
    /**
     * The owners whose {@link Owned} entities the read sees, or `undefined` for every owner (when
     * `readsEverything`). A Seller context sees only its Seller's, also one with a Store. Any other
     * context sees the global entities and those of its Store, if it has one.
     */
    readonly owners: readonly EntityOwner[] | undefined;
    /**
     * The owners whose entities of the given type the read sees: `owners`, and in a Seller context
     * also the global owner for the types whose global rows a Seller reads, the Facets and
     * FacetValues, as `restrictToSellerRows()` does in SQL.
     */
    ownersOf(entityType: EntityClass): readonly EntityOwner[] | undefined;
    /**
     * The Store the read is in: the context's Store, or in a Seller context the Store it names, if
     * any. Reading it throws, as `ctx.storeId` does, in any other context without a Store. A Seller
     * context gets no other Store, as the Store-scoped helpers of the {@link TransactionalConnection}
     * and the {@link ListQueryBuilder} read only the Seller's own rows whatever id they get.
     */
    readonly storeId: ID | undefined;
    /**
     * The Store whose StoreAware entities, Store records and stock locations the read is limited
     * to: `storeId`, or `undefined` for no limit when `readsEverything`.
     */
    readonly filterStoreId: ID | undefined;
    /**
     * The Store whose catalog a read of Products, ProductVariants or Collections is limited to:
     * `storeId`, or `undefined` when `readsEverything` and the context has no Store, as with several
     * Stores. A global context which has a Store, as under the single-Store rule, keeps it, so a
     * list can show the assignment row of that Store for each entry (`storeListingStatus`). Pass it only
     * to helpers which take a missing id as no Store filter: `getEntityOrThrow()`, the
     * ListQueryBuilder, and `findInCatalogOfRead()`.
     */
    readonly catalogStoreId: ID | undefined;
}

/**
 * @description
 * The {@link ReadScope} of a context. The SQL filters and the in-memory checks of a read both
 * take their rule from it.
 *
 * @internal
 */
export function getReadScope(ctx: RequestContext): ReadScope {
    const readsEverything = ctx.isGlobal && ctx.apiType !== 'shop';
    const storeOfRead = () => (ctx.isSellerContext ? ctx.store?.id : ctx.storeId);
    const owners = readsEverything ? undefined : getOwnersOfRead(ctx);
    return {
        readsEverything,
        owners,
        ownersOf(entityType) {
            return owners && ctx.isSellerContext && sellerReadsGlobalRows(entityType)
                ? [...owners, { kind: 'global' }]
                : owners;
        },
        get storeId() {
            return storeOfRead();
        },
        get filterStoreId() {
            return readsEverything ? undefined : storeOfRead();
        },
        get catalogStoreId() {
            return readsEverything && ctx.store == null ? undefined : storeOfRead();
        },
    };
}

function getOwnersOfRead(ctx: RequestContext): EntityOwner[] {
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
 * True if the entity can be read in the context: it has one of the owners which its
 * {@link ReadScope} reads for its type (`ownersOf()`).
 *
 * @internal
 */
export function isReadableOwned(ctx: RequestContext, entity: Owned): boolean {
    const owners = getReadScope(ctx).ownersOf(entity.constructor as EntityClass);
    if (!owners) {
        return true;
    }
    const owner = getOwnerOf(entity);
    return owners.some(readable => isSameOwner(readable, owner));
}

/**
 * @description
 * The entity if it can be read in the context, and `undefined` otherwise. For an Asset reached
 * through the entity which has it, use {@link shownWithHostOrUndefined}.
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
 * True if an Asset is shown with an entity which the context can read, such as the featured Asset
 * of a Product, or the logo in a custom field of a Seller. These are the Assets which the context
 * can read, and also those of a Seller: a Store sells the Products of its Sellers, so it shows
 * their images. The context still cannot find such an Asset by its id or in a list of Assets. An
 * Asset of another Store is not shown, and a Seller context sees only its own Seller's.
 *
 * The caller has already checked that the context can read the entity which has the Asset.
 *
 * @internal
 */
export function isAssetShownWithHost(ctx: RequestContext, asset: Owned): boolean {
    return isReadableOwned(ctx, asset) || (!ctx.isSellerContext && asset.ownerSellerId != null);
}

/**
 * @description
 * The Asset if it is shown with the entity which has it, and `undefined` otherwise (see
 * {@link isAssetShownWithHost}).
 *
 * @internal
 */
export function shownWithHostOrUndefined<T extends Owned>(
    ctx: RequestContext,
    asset: T | null | undefined,
): T | undefined {
    return asset && isAssetShownWithHost(ctx, asset) ? asset : undefined;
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
