import { describe, expect, it } from 'vitest';

import { buildListingFilterVariables, canPickListingsStore, getListingsPageMode } from './use-listings.js';

describe('getListingsPageMode', () => {
    it('shows My listings without Pending preset or Seller column in a Seller scope', () => {
        expect(getListingsPageMode({ kind: 'SELLER', sellerId: '5' })).toEqual({
            isSellerScope: true,
            isStoreScope: false,
            showPendingPreset: false,
            showSellerColumn: false,
            showStoreColumn: true,
            sellerId: '5',
            storeId: undefined,
        });
    });

    it('shows Pending preset and hides Store column in a Store scope', () => {
        expect(getListingsPageMode({ kind: 'STORE', storeId: '2' })).toEqual({
            isSellerScope: false,
            isStoreScope: true,
            showPendingPreset: true,
            showSellerColumn: true,
            showStoreColumn: false,
            sellerId: undefined,
            storeId: '2',
        });
    });

    it('shows both Seller and Store columns and Pending preset in a Global scope', () => {
        expect(getListingsPageMode({ kind: 'GLOBAL' })).toEqual({
            isSellerScope: false,
            isStoreScope: false,
            showPendingPreset: true,
            showSellerColumn: true,
            showStoreColumn: true,
            sellerId: undefined,
            storeId: undefined,
        });
    });
});

describe('buildListingFilterVariables', () => {
    it('restricts to seller listings in non-seller scopes and ignores empty filter objects', () => {
        expect(
            buildListingFilterVariables(
                { options: { take: 10, filter: {} } },
                { isSellerScope: false, pendingOnly: false },
            ),
        ).toEqual({
            options: {
                take: 10,
                filter: { sellerId: { isNull: false } },
            },
        });
    });

    it('adds PENDING status filter when pendingOnly is active', () => {
        expect(
            buildListingFilterVariables(
                { options: { take: 10 } },
                { isSellerScope: false, pendingOnly: true },
            ),
        ).toEqual({
            options: {
                take: 10,
                filter: {
                    _and: [{ sellerId: { isNull: false } }, { status: { eq: 'PENDING' } }],
                },
            },
        });
    });

    it('leaves options unchanged in a Seller scope without pendingOnly', () => {
        const input = { options: { take: 10 } };
        expect(buildListingFilterVariables(input, { isSellerScope: true, pendingOnly: false })).toBe(input);
    });

    it('filters by a specific sellerId when provided (for Seller detail block)', () => {
        expect(
            buildListingFilterVariables(
                { options: { take: 10, filter: { status: { eq: 'APPROVED' } } } },
                { isSellerScope: false, pendingOnly: false, sellerId: '7' },
            ),
        ).toEqual({
            options: {
                take: 10,
                filter: {
                    _and: [{ status: { eq: 'APPROVED' } }, { sellerId: { eq: '7' } }],
                },
            },
        });
    });
});

// OSS-2005 — the Store of the Listings page is picked on the page
describe('canPickListingsStore', () => {
    const coverage = (global: boolean, storeIds: string[]) => ({ global, storeIds, sellerIds: [] });

    it('offers the picker to an administrator with a global role assignment', () => {
        expect(canPickListingsStore({ kind: 'GLOBAL' }, coverage(true, []))).toBe(true);
        expect(canPickListingsStore({ kind: 'STORE', storeId: '1' }, coverage(true, []))).toBe(true);
    });

    it('offers it to an administrator of several Stores', () => {
        expect(canPickListingsStore({ kind: 'STORE', storeId: '1' }, coverage(false, ['1', '2']))).toBe(true);
    });

    it('offers nothing to the administrator of one Store or to a Seller', () => {
        expect(canPickListingsStore({ kind: 'STORE', storeId: '1' }, coverage(false, ['1']))).toBe(false);
        expect(canPickListingsStore({ kind: 'SELLER', sellerId: '5' }, coverage(true, []))).toBe(false);
    });
});
