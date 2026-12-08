import { describe, expect, it } from 'vitest';

import { getAllowedListingActions } from './use-set-listing-status.js';

const allow =
    (...perms: string[]) =>
    (requested: string[]) =>
        requested.some(p => perms.includes(p));

describe('getAllowedListingActions', () => {
    const pendingListing = { status: 'PENDING' as const, storeId: '1', sellerId: '10' };
    const approvedListing = { status: 'APPROVED' as const, storeId: '1', sellerId: '10' };
    const pausedListing = { status: 'PAUSED' as const, storeId: '1', sellerId: '10' };
    const shopListing = { status: 'APPROVED' as const, storeId: '1', sellerId: null };

    it('returns no actions for shop-owned listings or missing scope', () => {
        expect(getAllowedListingActions(shopListing, { kind: 'GLOBAL' }, allow('UpdateListing'))).toEqual([]);
        expect(getAllowedListingActions(pendingListing, undefined, allow('ApproveListing'))).toEqual([]);
    });

    it('allows approving a pending listing in GLOBAL or matching STORE scope with ApproveListing', () => {
        expect(getAllowedListingActions(pendingListing, { kind: 'GLOBAL' }, allow('ApproveListing'))).toEqual(
            ['approve'],
        );
        expect(
            getAllowedListingActions(
                pendingListing,
                { kind: 'STORE', storeId: '1' },
                allow('ApproveListing'),
            ),
        ).toEqual(['approve']);
        expect(
            getAllowedListingActions(
                pendingListing,
                { kind: 'STORE', storeId: '2' },
                allow('ApproveListing'),
            ),
        ).toEqual([]);
        expect(
            getAllowedListingActions(
                pendingListing,
                { kind: 'SELLER', sellerId: '10' },
                allow('ApproveListing', 'UpdateListing'),
            ),
        ).toEqual([]);
        expect(getAllowedListingActions(pendingListing, { kind: 'GLOBAL' }, allow('UpdateListing'))).toEqual(
            [],
        );
    });

    it('allows pausing an approved listing and resuming a paused listing with UpdateListing', () => {
        expect(getAllowedListingActions(approvedListing, { kind: 'GLOBAL' }, allow('UpdateListing'))).toEqual(
            ['pause'],
        );
        expect(
            getAllowedListingActions(
                approvedListing,
                { kind: 'STORE', storeId: '1' },
                allow('UpdateListing'),
            ),
        ).toEqual(['pause']);
        expect(
            getAllowedListingActions(
                approvedListing,
                { kind: 'SELLER', sellerId: '10' },
                allow('UpdateListing'),
            ),
        ).toEqual(['pause']);
        expect(
            getAllowedListingActions(
                approvedListing,
                { kind: 'SELLER', sellerId: '99' },
                allow('UpdateListing'),
            ),
        ).toEqual([]);
        expect(
            getAllowedListingActions(
                pausedListing,
                { kind: 'SELLER', sellerId: '10' },
                allow('UpdateListing'),
            ),
        ).toEqual(['resume']);
        expect(
            getAllowedListingActions(pausedListing, { kind: 'STORE', storeId: '2' }, allow('UpdateListing')),
        ).toEqual([]);
    });
});
