import { describe, expect, it } from 'vitest';

import { getChangedStock, getStockRows } from './listing-stock.js';

const level = { stockLocationId: '1', stockOnHand: 5, stockAllocated: 2 };
const locations = [
    { id: '1', name: 'Workshop' },
    { id: '2', name: 'Depot' },
];

describe('getStockRows', () => {
    it('has a row for each location of the Seller, also without stock', () => {
        expect(getStockRows([level], locations)).toEqual([
            { key: '1', name: 'Workshop', ...level },
            { key: '2', name: 'Depot', stockLocationId: '2', stockOnHand: 0, stockAllocated: 0 },
        ]);
    });

    it('leaves out the locations which are not of the Seller', () => {
        expect(getStockRows([level], locations, false)).toHaveLength(1);
    });

    it('has one row without a location when none is known', () => {
        expect(getStockRows([], [])).toEqual([{ key: 'only', stockOnHand: 0, stockAllocated: 0 }]);
    });
});

describe('getChangedStock', () => {
    const rows = getStockRows([level], locations);

    it('has only the changed rows', () => {
        expect(getChangedStock(rows, { '1': '5', '2': '3' })).toEqual([
            { stockLocationId: '2', stockOnHand: 3 },
        ]);
    });

    it.each(['', ' ', '-1', '1.5', 'x'])('ignores the invalid number "%s"', value => {
        expect(getChangedStock(rows, { '1': value })).toEqual([]);
    });
});
