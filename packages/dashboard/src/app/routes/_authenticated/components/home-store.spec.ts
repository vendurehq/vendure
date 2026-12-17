import { describe, expect, it } from 'vitest';

import { canPickHomeStore, resolveHomeScope } from './home-store.js';

describe('canPickHomeStore', () => {
    it('offers the Store select to an administrator with a global role assignment', () => {
        expect(canPickHomeStore({ global: true, storeIds: [], sellerIds: [] })).toBe(true);
    });

    it('offers it to an administrator of several Stores', () => {
        expect(canPickHomeStore({ global: false, storeIds: ['1', '2'], sellerIds: [] })).toBe(true);
    });

    it('offers nothing to the administrator of one Store', () => {
        expect(canPickHomeStore({ global: false, storeIds: ['1'], sellerIds: [] })).toBe(false);
    });
});

describe('resolveHomeScope', () => {
    it('uses the Store picked on Home', () => {
        expect(
            resolveHomeScope({
                scope: { kind: 'STORE', storeId: '1' },
                pickedStoreId: '2',
                firstStoreId: '1',
            }),
        ).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('uses the first Store in the All Stores scope, as Home never adds up several Stores', () => {
        expect(
            resolveHomeScope({ scope: { kind: 'GLOBAL' }, pickedStoreId: undefined, firstStoreId: '3' }),
        ).toEqual({ kind: 'STORE', storeId: '3' });
    });

    it("works in the Dashboard's Store without a pick", () => {
        expect(
            resolveHomeScope({
                scope: { kind: 'STORE', storeId: '1' },
                pickedStoreId: undefined,
                firstStoreId: '1',
            }),
        ).toBeUndefined();
    });

    it("works in the Dashboard's Seller scope without a pick", () => {
        expect(
            resolveHomeScope({
                scope: { kind: 'SELLER', sellerId: '5' },
                pickedStoreId: undefined,
                firstStoreId: '1',
            }),
        ).toBeUndefined();
    });

    it('waits for the Stores in the All Stores scope', () => {
        expect(
            resolveHomeScope({
                scope: { kind: 'GLOBAL' },
                pickedStoreId: undefined,
                firstStoreId: undefined,
            }),
        ).toBeUndefined();
    });
});
