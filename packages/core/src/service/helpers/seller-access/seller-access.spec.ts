import { ListingStatus, Permission } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import '../../../entity/index';
import { RequestContext } from '../../../api/common/request-context';
import type { EntityOwner } from '../../../connection/types';

import {
    canActForSeller,
    canCreateSellerListing,
    canDeleteListing,
    canSetListingStatus,
    getListingStatusPermission,
    getReadableListingFilter,
} from './seller-access';

function ctx(options: { activeUserId?: string | null; permissions?: Permission[] } = {}): RequestContext {
    const permissions = options.permissions ?? [];
    return {
        activeUserId: options.activeUserId === undefined ? 'user' : options.activeUserId,
        userHasPermissions: (wanted: Permission[]) => wanted.some(p => permissions.includes(p)),
    } as any;
}

const global: EntityOwner = { kind: 'global' };
const store1: EntityOwner = { kind: 'store', storeId: 1 };
const seller7: EntityOwner = { kind: 'seller', sellerId: 7 };

describe('canActForSeller()', () => {
    it('allows a global context', () => {
        expect(canActForSeller(ctx(), 7, global)).toBe(true);
    });

    it('refuses a Store context', () => {
        expect(canActForSeller(ctx(), 7, store1)).toBe(false);
    });

    it('allows a context of the same Seller only', () => {
        expect(canActForSeller(ctx(), 7, seller7)).toBe(true);
        expect(canActForSeller(ctx(), 8, seller7)).toBe(false);
    });

    it('allows trusted code without an active user', () => {
        expect(canActForSeller(ctx({ activeUserId: null }), 7, store1)).toBe(true);
    });
});

describe('canCreateSellerListing()', () => {
    it('allows a context of the Listing Store only', () => {
        expect(canCreateSellerListing(ctx(), { storeId: 1, sellerId: 7 }, store1)).toBe(true);
        expect(canCreateSellerListing(ctx(), { storeId: 2, sellerId: 7 }, store1)).toBe(false);
    });

    it('allows a global context and the Seller itself', () => {
        expect(canCreateSellerListing(ctx(), { storeId: 2, sellerId: 7 }, global)).toBe(true);
        expect(canCreateSellerListing(ctx(), { storeId: 2, sellerId: 7 }, seller7)).toBe(true);
        expect(canCreateSellerListing(ctx(), { storeId: 2, sellerId: 8 }, seller7)).toBe(false);
    });
});

describe('canDeleteListing()', () => {
    const deleter = ctx({ permissions: [Permission.DeleteListing] });
    const listing = { storeId: 1, sellerId: 7 };

    it('allows a global context with DeleteListing', () => {
        expect(canDeleteListing(deleter, listing, global)).toBe(true);
        expect(canDeleteListing(ctx({ permissions: [Permission.UpdateListing] }), listing, global)).toBe(
            false,
        );
    });

    it('allows a context of the Listing Store only', () => {
        expect(canDeleteListing(deleter, listing, store1)).toBe(true);
        expect(canDeleteListing(deleter, { storeId: 2, sellerId: 7 }, store1)).toBe(false);
        expect(canDeleteListing(ctx(), listing, store1)).toBe(false);
    });

    it("allows a context of the Listing's Seller only", () => {
        expect(canDeleteListing(deleter, listing, seller7)).toBe(true);
        expect(canDeleteListing(deleter, { storeId: 1, sellerId: 8 }, seller7)).toBe(false);
        expect(canDeleteListing(deleter, { storeId: 1, sellerId: null }, seller7)).toBe(false);
        expect(canDeleteListing(ctx(), listing, seller7)).toBe(false);
    });

    it('allows trusted code without an active user', () => {
        expect(canDeleteListing(ctx({ activeUserId: null }), listing, seller7)).toBe(true);
    });
});

describe('getListingStatusPermission()', () => {
    it('needs ApproveListing to approve or withdraw approval', () => {
        expect(getListingStatusPermission(ListingStatus.PENDING, ListingStatus.LISTED)).toBe(
            Permission.ApproveListing,
        );
        expect(getListingStatusPermission(ListingStatus.PENDING, ListingStatus.PAUSED)).toBe(
            Permission.ApproveListing,
        );
        expect(getListingStatusPermission(ListingStatus.LISTED, ListingStatus.PENDING)).toBe(
            Permission.ApproveListing,
        );
    });

    it('needs UpdateListing to pause and resume', () => {
        expect(getListingStatusPermission(ListingStatus.LISTED, ListingStatus.PAUSED)).toBe(
            Permission.UpdateListing,
        );
        expect(getListingStatusPermission(ListingStatus.PAUSED, ListingStatus.LISTED)).toBe(
            Permission.UpdateListing,
        );
    });

    it('needs nothing for no change', () => {
        expect(getListingStatusPermission(ListingStatus.PAUSED, ListingStatus.PAUSED)).toBeUndefined();
    });
});

describe('canSetListingStatus()', () => {
    const pending = { storeId: 1, sellerId: 7, status: ListingStatus.PENDING };
    const approved = { storeId: 1, sellerId: 7, status: ListingStatus.LISTED };

    it('lets a Store approve with ApproveListing in its own Store', () => {
        const approver = ctx({ permissions: [Permission.ApproveListing] });
        expect(canSetListingStatus(approver, pending, ListingStatus.LISTED, store1)).toBe(true);
        expect(canSetListingStatus(approver, { ...pending, storeId: 2 }, ListingStatus.LISTED, store1)).toBe(
            false,
        );
    });

    it('does not let UpdateListing approve', () => {
        const updater = ctx({ permissions: [Permission.UpdateListing] });
        expect(canSetListingStatus(updater, pending, ListingStatus.LISTED, store1)).toBe(false);
        expect(canSetListingStatus(updater, approved, ListingStatus.PAUSED, store1)).toBe(true);
    });

    it('lets a Seller pause its own Listing, but not approve it', () => {
        const sellerAdmin = ctx({ permissions: [Permission.UpdateListing, Permission.ApproveListing] });
        expect(canSetListingStatus(sellerAdmin, approved, ListingStatus.PAUSED, seller7)).toBe(true);
        expect(canSetListingStatus(sellerAdmin, pending, ListingStatus.LISTED, seller7)).toBe(false);
        expect(
            canSetListingStatus(sellerAdmin, { ...approved, sellerId: 8 }, ListingStatus.PAUSED, seller7),
        ).toBe(false);
    });

    it('checks the permission globally in a global context', () => {
        expect(canSetListingStatus(ctx(), pending, ListingStatus.LISTED, global)).toBe(false);
        const targets: unknown[] = [];
        const globalChecker = {
            activeUserId: 'user',
            userHasPermissions: (wanted: Permission[], target?: unknown) => {
                targets.push(target);
                return (target as any)?.kind === 'global' && wanted.includes(Permission.ApproveListing);
            },
        } as any;
        expect(canSetListingStatus(globalChecker, pending, ListingStatus.LISTED, global)).toBe(true);
        expect(targets).toEqual([{ kind: 'global' }]);
    });

    it('lets trusted code without an active user make any change', () => {
        expect(canSetListingStatus(ctx({ activeUserId: null }), pending, ListingStatus.LISTED, store1)).toBe(
            true,
        );
    });
});

describe('getReadableListingFilter()', () => {
    it('reads every Listing globally, a Store its own, and a Seller its own', () => {
        expect(getReadableListingFilter(ctx(), global)).toEqual({});
        expect(getReadableListingFilter(ctx(), store1)).toEqual({ storeId: 1 });
        expect(getReadableListingFilter(ctx(), seller7)).toEqual({ sellerId: 7 });
    });
});
