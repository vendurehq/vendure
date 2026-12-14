import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { ListingStatus } from '../../../entity/listing/listing.entity';

/**
 * Who a context acts as, for the rules about Sellers:
 *
 * - `global`: a global context, which acts for every Store and Seller.
 * - `store`: a context in a Store, which acts for that Store.
 * - `seller`: a context of a Seller, which acts for that Seller.
 *
 * @internal
 */
export type SellerActingScope =
    | { kind: 'global' }
    | { kind: 'store'; storeId: ID }
    | { kind: 'seller'; sellerId: ID };

/**
 * The scope the context acts as.
 *
 * @internal
 */
export function getSellerActingScope(ctx: RequestContext): SellerActingScope {
    if (ctx.isSellerContext) {
        return { kind: 'seller', sellerId: ctx.sellerId };
    }
    return ctx.isGlobal ? { kind: 'global' } : { kind: 'store', storeId: ctx.storeId };
}

/**
 * True if the context may create an entity owned by the Seller, or a Listing for it: a global
 * context, or a context of that Seller. A Store context may not, because a Seller is not part of a
 * Store. A context with no active user is trusted server code, and may.
 *
 * @internal
 */
export function canActForSeller(
    ctx: RequestContext,
    sellerId: ID,
    scope: SellerActingScope = getSellerActingScope(ctx),
): boolean {
    if (ctx.activeUserId == null || scope.kind === 'global') {
        return true;
    }
    return scope.kind === 'seller' && idsAreEqual(scope.sellerId, sellerId);
}

/**
 * True if the context may create a Listing of the Seller in the Store, which starts as `PENDING`:
 * a global context, a context of that Store, or a context of that Seller.
 *
 * @internal
 */
export function canCreateSellerListing(
    ctx: RequestContext,
    listing: { storeId: ID; sellerId: ID },
    scope: SellerActingScope = getSellerActingScope(ctx),
): boolean {
    if (scope.kind === 'store') {
        return idsAreEqual(scope.storeId, listing.storeId);
    }
    return canActForSeller(ctx, listing.sellerId, scope);
}

/**
 * The permission which a change of a seller Listing's status needs. A change to or from `PENDING`
 * approves the Listing or withdraws its approval, which is the Store's decision: `ApproveListing`.
 * Pausing an approved Listing and putting it back on sale needs `UpdateListing`. So a paused
 * Listing has always been approved. No change needs no permission.
 *
 * @internal
 */
export function getListingStatusPermission(
    from: ListingStatus,
    to: ListingStatus,
): Permission.ApproveListing | Permission.UpdateListing | undefined {
    if (from === to) {
        return undefined;
    }
    if (from === ListingStatus.PENDING || to === ListingStatus.PENDING) {
        return Permission.ApproveListing;
    }
    return Permission.UpdateListing;
}

/**
 * True if the context may change the status of the seller Listing as
 * {@link getListingStatusPermission} describes:
 *
 * - A global context may, with the permission.
 * - A Store context may, in its own Store, with the permission held there.
 * - A Seller context may pause its own Listings and put them back on sale, with `UpdateListing`,
 *   and may not approve them.
 *
 * A context with no active user is trusted server code, such as a marketplace plugin applying its
 * own approval policy, and may make any change.
 *
 * @internal
 */
export function canSetListingStatus(
    ctx: RequestContext,
    listing: { storeId: ID; sellerId: ID | null; status: ListingStatus },
    to: ListingStatus,
    scope: SellerActingScope = getSellerActingScope(ctx),
): boolean {
    const permission = getListingStatusPermission(listing.status, to);
    if (!permission || ctx.activeUserId == null) {
        return true;
    }
    switch (scope.kind) {
        case 'global':
            return ctx.userHasPermissions([permission], 'global');
        case 'store':
            return idsAreEqual(scope.storeId, listing.storeId) && ctx.userHasPermissions([permission]);
        case 'seller':
            return (
                permission === Permission.UpdateListing &&
                listing.sellerId != null &&
                idsAreEqual(scope.sellerId, listing.sellerId) &&
                ctx.userHasPermissions([permission])
            );
    }
}

/**
 * Which Listings the context reads: every Listing in a global context, those of its Store in a
 * Store context, and its own in a Seller context, in the Store it names, if any.
 *
 * @internal
 */
export function getReadableListingFilter(
    ctx: RequestContext,
    scope: SellerActingScope = getSellerActingScope(ctx),
): { storeId?: ID; sellerId?: ID } {
    switch (scope.kind) {
        case 'global':
            return {};
        case 'store':
            return { storeId: scope.storeId };
        case 'seller': {
            // A Store which the Seller context names narrows its Listings to that Store
            const storeId = ctx.store?.id;
            return storeId != null ? { sellerId: scope.sellerId, storeId } : { sellerId: scope.sellerId };
        }
    }
}
