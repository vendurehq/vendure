import { describe, expect, it } from 'vitest';

import { canShowHomeStoreTable, getFindingLink, resolveHomeScope } from './home-store.js';

const allStores = { global: true, storeIds: [], sellerIds: [] };
const twoStores = { global: false, storeIds: ['1', '2'], sellerIds: [] };
const scope = { kind: 'GLOBAL' as const };

describe('canShowHomeStoreTable', () => {
    it('lists the Stores for an administrator with a global role assignment', () => {
        expect(canShowHomeStoreTable({ scope, coverage: allStores, storeCount: 2 })).toBe(true);
    });

    it('lists them for an administrator of several Stores', () => {
        expect(canShowHomeStoreTable({ scope, coverage: twoStores, storeCount: 2 })).toBe(true);
    });

    it('offers nothing to the administrator of one Store', () => {
        expect(
            canShowHomeStoreTable({
                scope,
                coverage: { global: false, storeIds: ['1'], sellerIds: [] },
                storeCount: 1,
            }),
        ).toBe(false);
    });

    it('offers nothing to the superadmin of an installation with one Store', () => {
        expect(canShowHomeStoreTable({ scope, coverage: allStores, storeCount: 1 })).toBe(false);
    });

    it('offers nothing in a Seller scope, where Home shows the orders of the Seller', () => {
        expect(
            canShowHomeStoreTable({
                scope: { kind: 'SELLER', sellerId: '5' },
                coverage: allStores,
                storeCount: 2,
            }),
        ).toBe(false);
    });
});

describe('resolveHomeScope', () => {
    const resolve = (input: Partial<Parameters<typeof resolveHomeScope>[0]>) =>
        resolveHomeScope({
            scope: { kind: 'STORE', storeId: '1' },
            coverage: allStores,
            pickedStoreId: undefined,
            firstStoreId: '1',
            storeCount: 2,
            ...input,
        });

    it('uses the Store picked on Home', () => {
        expect(resolve({ pickedStoreId: '2' })).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('uses the first Store in the All Stores scope, as Home never adds up several Stores', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, firstStoreId: '3' })).toEqual({
            kind: 'STORE',
            storeId: '3',
        });
    });

    it("works in the Dashboard's Store without a pick", () => {
        expect(resolve({})).toBeUndefined();
    });

    it("works in the Dashboard's Seller scope, also with a Store in the link", () => {
        expect(resolve({ scope: { kind: 'SELLER', sellerId: '5' } })).toBeUndefined();
        expect(resolve({ scope: { kind: 'SELLER', sellerId: '5' }, pickedStoreId: '2' })).toBeUndefined();
    });

    it('keeps the global scope of an installation with one Store', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, storeCount: 1 })).toBeUndefined();
        expect(resolve({ scope: { kind: 'GLOBAL' }, pickedStoreId: '1', storeCount: 1 })).toBeUndefined();
    });

    it('ignores a picked Store which the role assignments do not cover', () => {
        expect(resolve({ coverage: twoStores, pickedStoreId: '9' })).toBeUndefined();
        expect(resolve({ scope: { kind: 'GLOBAL' }, coverage: twoStores, pickedStoreId: '9' })).toEqual({
            kind: 'STORE',
            storeId: '1',
        });
    });

    it('waits for the Stores in the All Stores scope', () => {
        expect(
            resolve({ scope: { kind: 'GLOBAL' }, firstStoreId: undefined, storeCount: 0 }),
        ).toBeUndefined();
    });
});

describe('getFindingLink', () => {
    it('opens the Markets of the Store Home shows', () => {
        expect(
            getFindingLink({
                route: '/markets',
                homeStoreId: '2',
                dashboardScope: { kind: 'STORE', storeId: '1' },
            }),
        ).toEqual({ to: '/markets', search: { store: '2' } });
    });

    it("opens another page when the Dashboard's scope covers the Store Home shows", () => {
        const link = { to: '/payment-methods' };
        expect(
            getFindingLink({
                route: '/payment-methods',
                homeStoreId: '2',
                dashboardScope: { kind: 'STORE', storeId: '2' },
            }),
        ).toEqual(link);
        expect(
            getFindingLink({
                route: '/payment-methods',
                homeStoreId: '2',
                dashboardScope: { kind: 'GLOBAL' },
            }),
        ).toEqual(link);
    });

    it('gives no link to a page which would open in another Store', () => {
        expect(
            getFindingLink({
                route: '/payment-methods',
                homeStoreId: '2',
                dashboardScope: { kind: 'STORE', storeId: '1' },
            }),
        ).toBeUndefined();
    });
});
