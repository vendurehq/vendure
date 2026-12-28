import { describe, expect, it } from 'vitest';

import { getSaleableByStore, getSharedValue, type StockStore } from './store-stock.js';

function store(code: string, outOfStockThreshold = 0, trackInventory = true): StockStore {
    return { id: code, code, outOfStockThreshold, trackInventory };
}

const inheriting = {
    trackInventory: 'INHERIT' as const,
    useStoreOutOfStockThreshold: true,
    outOfStockThreshold: 3,
};
const level = { stockOnHand: 120, stockAllocated: 8, trackInventory: 'INHERIT' as const };

function saleable(...args: Parameters<typeof getSaleableByStore>) {
    return getSaleableByStore(...args).map(({ value, stores }) => [value, stores.map(({ code }) => code)]);
}

describe('getSaleableByStore()', () => {
    it('gives one value when the Stores have the same settings', () => {
        expect(saleable(level, inheriting, [store('alpha'), store('beta')])).toEqual([
            [112, ['alpha', 'beta']],
        ]);
    });

    it('gives a value for each threshold the variant takes from its Stores, the most common first', () => {
        expect(saleable(level, inheriting, [store('beta', -5), store('alpha'), store('gamma')])).toEqual([
            [112, ['alpha', 'gamma']],
            [117, ['beta']],
        ]);
    });

    it('uses the threshold of the variant in every Store when it has its own', () => {
        const own = { ...inheriting, useStoreOutOfStockThreshold: false };
        expect(saleable(level, own, [store('alpha'), store('beta', -5)])).toEqual([[109, ['alpha', 'beta']]]);
    });

    it('has no limit in a Store that does not track inventory', () => {
        expect(saleable(level, inheriting, [store('alpha'), store('beta', 0, false)])).toEqual([
            [112, ['alpha']],
            [null, ['beta']],
        ]);
    });

    it('lets the stock level decide the tracking for every Store', () => {
        const tracked = { ...level, trackInventory: 'TRUE' as const };
        expect(saleable(tracked, inheriting, [store('alpha'), store('beta', 0, false)])).toEqual([
            [112, ['alpha', 'beta']],
        ]);
    });
});

describe('getSharedValue()', () => {
    it('is undefined when the Stores differ or there is none', () => {
        const getValue = ({ outOfStockThreshold }: StockStore) => outOfStockThreshold;
        expect(getSharedValue([store('alpha', 2), store('beta', 2)], getValue)).toBe(2);
        expect(getSharedValue([store('alpha', 2), store('beta')], getValue)).toBeUndefined();
        expect(getSharedValue([], getValue)).toBeUndefined();
    });
});
