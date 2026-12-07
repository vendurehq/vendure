import { afterEach, describe, expect, it } from 'vitest';

import {
    chooseDefaultScope,
    getScopeCoverage,
    getScopeHeaders,
    getScopeKey,
    isScopeCovered,
    readStoredScope,
    ScopeCoverage,
    writeStoredScope,
} from './scope.js';

const keys = {
    storeHeaderKey: 'vendure-store',
    sellerHeaderKey: 'vendure-seller',
    marketCodeKey: 'vendure-market',
};
const storeAdmin: ScopeCoverage = { global: false, storeIds: ['2', '3'], sellerIds: [] };
const sellerAdmin: ScopeCoverage = { global: false, storeIds: [], sellerIds: ['7'] };
const globalAdmin: ScopeCoverage = { global: true, storeIds: [], sellerIds: [] };

describe('getScopeCoverage()', () => {
    it('ignores assignments without permissions', () => {
        expect(
            getScopeCoverage({
                global: [],
                stores: [
                    { storeId: '2', permissions: ['ReadProduct'] },
                    { storeId: '3', permissions: [] },
                ],
                sellers: [{ sellerId: '7', permissions: ['ReadOrder'] }],
            }),
        ).toEqual({ global: false, storeIds: ['2'], sellerIds: ['7'] });
        expect(getScopeCoverage(undefined)).toEqual({ global: false, storeIds: [], sellerIds: [] });
    });
});

describe('isScopeCovered()', () => {
    it('covers the global scope only with a global assignment', () => {
        expect(isScopeCovered({ kind: 'GLOBAL' }, globalAdmin)).toBe(true);
        expect(isScopeCovered({ kind: 'GLOBAL' }, storeAdmin)).toBe(false);
    });

    it('covers every Store and Seller with a global assignment', () => {
        expect(isScopeCovered({ kind: 'STORE', storeId: '9' }, globalAdmin)).toBe(true);
        expect(isScopeCovered({ kind: 'SELLER', sellerId: '9' }, globalAdmin)).toBe(true);
    });

    it("covers a Seller in a Store through the Seller's assignment", () => {
        expect(isScopeCovered({ kind: 'SELLER', sellerId: '7', storeId: '2' }, sellerAdmin)).toBe(true);
        expect(isScopeCovered({ kind: 'SELLER', sellerId: '8' }, sellerAdmin)).toBe(false);
    });
});

describe('chooseDefaultScope()', () => {
    it('keeps the last scope while it is covered', () => {
        const lastScope = { kind: 'STORE' as const, storeId: '3', marketCode: 'ch' };
        expect(
            chooseDefaultScope({
                lastScope,
                coverage: storeAdmin,
                firstStoreId: '2',
                firstSellerId: undefined,
            }),
        ).toBe(lastScope);
    });

    it('falls back to the first Store when the assignment of the last scope is lost', () => {
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '5' },
                coverage: storeAdmin,
                firstStoreId: '2',
                firstSellerId: undefined,
            }),
        ).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('chooses the first Seller of an admin with no Store', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: sellerAdmin,
                firstStoreId: undefined,
                firstSellerId: '7',
            }),
        ).toEqual({ kind: 'SELLER', sellerId: '7' });
    });

    it('does not choose the global scope while there is a Store', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: globalAdmin,
                firstStoreId: '1',
                firstSellerId: '7',
            }),
        ).toEqual({ kind: 'STORE', storeId: '1' });
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'GLOBAL' },
                coverage: globalAdmin,
                firstStoreId: '1',
                firstSellerId: undefined,
            }),
        ).toEqual({ kind: 'GLOBAL' });
    });

    it('chooses nothing without coverage', () => {
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '2' },
                coverage: { global: false, storeIds: [], sellerIds: [] },
                firstStoreId: undefined,
                firstSellerId: undefined,
            }),
        ).toBeUndefined();
    });
});

describe('getScopeHeaders()', () => {
    it('sends no header in a global scope', () => {
        expect(getScopeHeaders({ kind: 'GLOBAL' }, keys)).toEqual({});
        expect(getScopeHeaders(undefined, keys)).toEqual({});
    });

    it('sends the Store and its Market', () => {
        expect(getScopeHeaders({ kind: 'STORE', storeId: '2', marketCode: 'ch' }, keys)).toEqual({
            'vendure-store': '2',
            'vendure-market': 'ch',
        });
    });

    it('sends both ids for a Seller in a Store, and no Market without a Store', () => {
        expect(getScopeHeaders({ kind: 'SELLER', sellerId: '7', storeId: '2' }, keys)).toEqual({
            'vendure-seller': '7',
            'vendure-store': '2',
        });
        expect(getScopeHeaders({ kind: 'SELLER', sellerId: '7', marketCode: 'ch' }, keys)).toEqual({
            'vendure-seller': '7',
        });
    });
});

describe('getScopeKey()', () => {
    it('is equal for equal scopes and differs with the Market', () => {
        expect(getScopeKey({ kind: 'STORE', storeId: '2' })).toBe(
            getScopeKey({ kind: 'STORE', storeId: '2' }),
        );
        expect(getScopeKey({ kind: 'STORE', storeId: '2' })).not.toBe(
            getScopeKey({ kind: 'STORE', storeId: '2', marketCode: 'ch' }),
        );
    });
});

describe('stored scope', () => {
    afterEach(() => localStorage.clear());

    it('round-trips and ignores a malformed value', () => {
        writeStoredScope({ kind: 'SELLER', sellerId: '7', storeId: '2' });
        expect(readStoredScope()).toEqual({ kind: 'SELLER', sellerId: '7', storeId: '2' });
        localStorage.setItem('vendure-active-scope', '{"kind":"CHANNEL"}');
        expect(readStoredScope()).toBeUndefined();
        writeStoredScope(undefined);
        expect(readStoredScope()).toBeUndefined();
    });
});
