import { describe, expect, it } from 'vitest';

import {
    getOrderListScope,
    getOrderListStore,
    getOrderScope,
    validateOrderListSearch,
    validateOrderSearch,
} from './order-scope.js';

// OSS-2005
describe('validateOrderSearch', () => {
    it('keeps a Store ID', () => {
        expect(validateOrderSearch({ store: '2' })).toEqual({ store: '2' });
        expect(validateOrderSearch({ store: 'a1b2' })).toEqual({ store: 'a1b2' });
    });

    it('keeps a numeric Store ID, which the router parses to a number', () => {
        expect(validateOrderSearch({ store: 2 })).toEqual({ store: '2' });
    });

    it('drops an empty or malformed Store', () => {
        expect(validateOrderSearch({ store: '' })).toEqual({});
        expect(validateOrderSearch({ store: { id: '2' } })).toEqual({});
        expect(validateOrderSearch({})).toEqual({});
    });
});

describe('getOrderScope', () => {
    it("is the order's Store and Market", () => {
        expect(getOrderScope({ storeId: '2', market: { code: 'eu' } }, '3')).toEqual({
            kind: 'STORE',
            storeId: '2',
            marketCode: 'eu',
        });
    });

    it("is the order's Store for an order without a Market", () => {
        expect(getOrderScope({ storeId: '2', market: null }, undefined)).toEqual({
            kind: 'STORE',
            storeId: '2',
            marketCode: undefined,
        });
    });

    it('is the Store the order was read in for an order without a Store', () => {
        expect(getOrderScope({ storeId: null }, '3')).toEqual({ kind: 'STORE', storeId: '3' });
        expect(getOrderScope({ storeId: null }, undefined)).toBeUndefined();
    });
});

describe('the Store of the order list', () => {
    it('keeps the other search params', () => {
        expect(validateOrderListSearch({ store: 2, page: 3, sort: 'code' })).toEqual({
            store: '2',
            page: 3,
            sort: 'code',
        });
        expect(validateOrderListSearch({ store: '', page: 3 })).toEqual({ page: 3 });
    });

    it('is a Store, every Store for `all`, or the Dashboard scope without one', () => {
        expect(getOrderListScope('2')).toEqual({ kind: 'STORE', storeId: '2' });
        expect(getOrderListScope('all')).toEqual({ kind: 'GLOBAL' });
        expect(getOrderListScope(undefined)).toBeUndefined();
    });

    it('goes back to the search param from the scope picked', () => {
        expect(getOrderListStore({ kind: 'STORE', storeId: '2', marketCode: 'eu' })).toBe('2');
        expect(getOrderListStore({ kind: 'GLOBAL' })).toBe('all');
        expect(getOrderListStore({ kind: 'SELLER', sellerId: '4' })).toBeUndefined();
    });
});
