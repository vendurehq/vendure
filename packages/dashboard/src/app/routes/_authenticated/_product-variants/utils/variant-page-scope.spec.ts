import { describe, expect, it } from 'vitest';

import { getVariantPageScope } from './variant-page-scope.js';

const inStore = (storeId: string) => ({ kind: 'STORE', storeId }) as const;
const allStores = { kind: 'GLOBAL' } as const;

describe('getVariantPageScope', () => {
    it('shows every Store to an administrator who reads all of them, also from a link with a Store', () => {
        const scopes = { global: ['ReadCatalog', 'UpdateCatalog'], stores: [] };
        expect(getVariantPageScope(undefined, inStore('1'), scopes)).toEqual(allStores);
        expect(getVariantPageScope('2', inStore('1'), scopes)).toEqual(allStores);
        expect(getVariantPageScope('all', undefined, scopes)).toEqual(allStores);
    });

    it('keeps an administrator of some Stores in one Store', () => {
        const scopes = {
            global: [],
            stores: ['1', '2'].map(storeId => ({ storeId, permissions: ['ReadCatalog', 'UpdateCatalog'] })),
        };
        expect(getVariantPageScope(undefined, inStore('1'), scopes)).toBeUndefined();
        expect(getVariantPageScope('2', inStore('1'), scopes)).toEqual(inStore('2'));
    });

    it('does not take away what a role in one Store can change', () => {
        const scopes = {
            global: ['ReadCatalog', 'UpdateProduct'],
            stores: [{ storeId: '1', permissions: ['UpdatePriceList'] }],
        };
        expect(getVariantPageScope(undefined, inStore('1'), scopes)).toBeUndefined();
        expect(getVariantPageScope('1', undefined, scopes)).toEqual(inStore('1'));
    });

    it('shows every Store when the role in a Store adds nothing the page can save', () => {
        const scopes = {
            global: ['ReadCatalog', 'UpdateCatalog'],
            stores: [{ storeId: '1', permissions: ['UpdateProduct', 'UpdateOrder'] }],
        };
        expect(getVariantPageScope(undefined, inStore('1'), scopes)).toEqual(allStores);
    });

    it('stays with the Seller an administrator works as, unless the link names a Store', () => {
        const scopes = { global: ['ReadCatalog', 'UpdateCatalog'], stores: [] };
        const seller = { kind: 'SELLER', sellerId: '7' } as const;
        expect(getVariantPageScope(undefined, seller, scopes)).toBeUndefined();
        expect(getVariantPageScope('2', seller, scopes)).toEqual(allStores);
    });

    it('follows the link until the role assignments are known', () => {
        expect(getVariantPageScope('2', undefined, undefined)).toEqual(inStore('2'));
        expect(getVariantPageScope(undefined, undefined, undefined)).toBeUndefined();
    });
});
