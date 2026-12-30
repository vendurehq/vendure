import { describe, expect, it } from 'vitest';

import { getFirstStores, getRevenueAmounts, type OverviewStore } from './store-overview.js';

const store = (id: string, currencyCode: OverviewStore['defaultMarket']['currencyCode'] = 'EUR') => ({
    id,
    code: `store-${id}`,
    defaultMarket: { currencyCode },
});
const stores = (...ids: string[]) => ids.map(id => store(id));
const ids = (result: OverviewStore[]) => result.map(({ id }) => id);

describe('getFirstStores', () => {
    const shop = stores('1', '2', '3', '4', '5', '6', '7', '8');

    it('starts with the Stores with the most orders and fills up with the first ones', () => {
        expect(ids(getFirstStores({ topStores: stores('8', '2'), stores: shop, keep: [] }))).toEqual([
            '8',
            '2',
            '1',
            '3',
            '4',
            '5',
        ]);
    });

    it('adds the Stores that keep their row once, after the others', () => {
        expect(ids(getFirstStores({ topStores: [], stores: shop, keep: stores('2', '9') }))).toEqual([
            '1',
            '2',
            '3',
            '4',
            '5',
            '6',
            '9',
        ]);
    });
});

describe('getRevenueAmounts', () => {
    it("starts with the currency of the Store's default Market and adds nothing up", () => {
        const revenue = [
            { currencyCode: 'CHF' as const, totalWithTax: 9000 },
            { currencyCode: 'EUR' as const, totalWithTax: 1200 },
        ];
        expect(getRevenueAmounts({ store: store('1', 'EUR'), revenue })).toEqual([revenue[1], revenue[0]]);
        expect(getRevenueAmounts({ store: store('1', 'USD'), revenue })).toEqual(revenue);
    });

    it('shows a zero for a Store without orders', () => {
        expect(getRevenueAmounts({ store: store('1', 'CHF'), revenue: [] })).toEqual([
            { currencyCode: 'CHF', totalWithTax: 0 },
        ]);
    });
});
