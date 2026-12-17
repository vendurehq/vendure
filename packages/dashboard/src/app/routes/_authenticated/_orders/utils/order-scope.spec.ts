import { describe, expect, it } from 'vitest';

import { getOrderScope, validateOrderListSearch } from './order-scope.js';

// OSS-2005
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
});
