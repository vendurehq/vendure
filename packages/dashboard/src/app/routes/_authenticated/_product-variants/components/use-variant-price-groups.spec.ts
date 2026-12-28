import { describe, expect, it } from 'vitest';

import type { PriceStores, VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import { priceKey, type PriceRow } from '../../../../common/prices/variant-prices.js';

import { groupsToShowFirst, groupVariantPrices } from './use-variant-price-groups.js';

function baseList(storeId: string, currencyCode = 'EUR'): VariantPriceList {
    return {
        id: `${storeId}-${currencyCode}`,
        name: `Base prices (${currencyCode})`,
        code: `base-${storeId}-${currencyCode}`,
        currencyCode,
        createdAt: '',
        updatedAt: '',
        owner: { kind: 'STORE', storeId, sellerId: null },
        isBase: true,
        marketIds: [],
        priority: 0,
        pricesIncludeTax: true,
        targets: [{ type: 'public', targetId: null }],
        enabled: true,
        validFrom: null,
        validUntil: null,
        percentageAdjustment: null,
    };
}

const shared: VariantPriceList = {
    ...baseList('none'),
    id: 'shared',
    name: 'Default prices (EUR)',
    code: 'default-eur',
    owner: { kind: 'GLOBAL', storeId: null, sellerId: null },
    isBase: false,
};

function price(list: VariantPriceList, input: Partial<PriceRow> = {}): PriceRow {
    return {
        id: `${list.id}-${input.minQuantity ?? 1}`,
        list,
        type: 'FIXED_PRICE',
        value: '10.00',
        minQuantity: 1,
        ...input,
    };
}

function shop(...stores: Array<{ id: string; status?: 'LISTED' | 'NOT_LISTED'; currencies?: string[] }>) {
    return {
        totalItems: stores.length,
        items: stores.map(({ id, status = 'LISTED', currencies = ['EUR'] }) => ({
            status,
            sellerListings: [],
            store: {
                id,
                code: id,
                markets: {
                    totalItems: currencies.length,
                    items: currencies.map(currencyCode => ({
                        id: `${id}-${currencyCode}`,
                        code: `${id}-${currencyCode}`,
                        currencyCode,
                        pricesIncludeTax: true,
                    })),
                },
            },
        })),
    } as PriceStores;
}

function group(rows: PriceRow[], lists: VariantPriceList[], stores: PriceStores) {
    const product = { kind: 'GLOBAL', storeId: null, sellerId: null } as const;
    const { groups, inheriting } = groupVariantPrices({ rows, lists, product, stores, global: true });
    return {
        groups: groups.map(({ list, indexes, missing }) => ({ id: list.id, indexes, missing })),
        inheriting: inheriting.map(list => list.id),
    };
}

describe('groupVariantPrices', () => {
    it('has one group per price list, with its prices by quantity', () => {
        const alpha = baseList('alpha');
        expect(
            group([price(alpha, { minQuantity: 10 }), price(alpha)], [alpha], shop({ id: 'alpha' })),
        ).toEqual({
            groups: [{ id: 'alpha-EUR', indexes: [1, 0], missing: false }],
            inheriting: [],
        });
    });

    it('shows the price a Store misses in the currency of one of its Markets', () => {
        const euro = baseList('alpha');
        const franc = baseList('alpha', 'CHF');
        const stores = shop({ id: 'alpha', currencies: ['EUR', 'CHF'] });
        expect(group([price(euro)], [euro, franc], stores).groups).toEqual([
            { id: 'alpha-CHF', indexes: [], missing: true },
            { id: 'alpha-EUR', indexes: [0], missing: false },
        ]);
    });

    it('gives a Store that takes the shared default price no group of its own', () => {
        const alpha = baseList('alpha');
        expect(group([price(shared)], [alpha], shop({ id: 'alpha' }))).toEqual({
            groups: [{ id: 'shared', indexes: [0], missing: false }],
            inheriting: ['alpha-EUR'],
        });
    });

    it('asks for no price in a Store that does not sell the variant', () => {
        const beta = baseList('beta');
        const stores = shop({ id: 'alpha' }, { id: 'beta', status: 'NOT_LISTED' });
        expect(group([price(baseList('alpha'))], [beta], stores).groups.map(({ id }) => id)).toEqual([
            'alpha-EUR',
        ]);
    });
});

describe('groupsToShowFirst', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const rows = names.map(name => price(baseList(name)));
    const groups = rows.map(({ list }, index) => ({
        list,
        indexes: [index],
        reach: { names: [], complete: true },
        missing: false,
    }));
    const shownStores = (...args: Parameters<typeof groupsToShowFirst>) =>
        groupsToShowFirst(...args).map(({ list }) => list.owner?.storeId);

    it('shows the first 6 regular prices', () => {
        expect(shownStores(groups, rows, new Map())).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });

    it('gives a missing price, a changed one and a refused one a place before regular ones', () => {
        const changed = rows.map((row, index) => (index === 6 ? { ...row, id: undefined } : row));
        const withMissing = groups.map((item, index) => (index === 5 ? { ...item, missing: true } : item));
        const refused = new Map([[priceKey(rows[7]), 'Someone else changed this price.']]);
        expect(shownStores(withMissing, changed, refused)).toEqual(['a', 'b', 'c', 'f', 'g', 'h']);
    });

    it('shows every price that needs attention, also when there are more than 6', () => {
        const missing = groups.map(item => ({ ...item, missing: true }));
        expect(shownStores(missing, rows, new Map())).toHaveLength(8);
    });
});
