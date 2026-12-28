import { describe, expect, it } from 'vitest';

import type { PriceStores, VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import type { PriceRow } from '../../../../common/prices/variant-prices.js';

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

function market(code: string, currencyCode: string) {
    return { id: code, code, currencyCode, pricesIncludeTax: true };
}

function page<T>(items: T[]) {
    return { totalItems: items.length, items };
}

interface ShopStore {
    id: string;
    status?: 'LISTED' | 'PAUSED' | 'NOT_LISTED';
    currencies?: string[];
    /** The Markets in place of one per currency, all in euros. */
    markets?: string[];
}

function shop(...stores: ShopStore[]) {
    return {
        totalItems: stores.length,
        items: stores.map(({ id, status = 'LISTED', currencies = ['EUR'], markets }) => ({
            status,
            sellerListings: [],
            store: {
                id,
                code: id,
                markets: page(
                    markets
                        ? markets.map(code => market(code, 'EUR'))
                        : currencies.map(currencyCode => market(`${id}-${currencyCode}`, currencyCode)),
                ),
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

describe('the places a price names', () => {
    const product = { kind: 'GLOBAL', storeId: null, sellerId: null } as const;
    function places(list: VariantPriceList, ...stores: ShopStore[]) {
        const { groups } = groupVariantPrices({
            rows: [price(list)],
            lists: [],
            product,
            stores: shop(...stores),
            global: true,
        });
        return groups[0].places;
    }

    it('are the Markets of the only Store, when it has several', () => {
        expect(places(baseList('alpha'), { id: 'alpha', markets: ['de', 'at'] })).toEqual({
            unit: 'MARKETS',
            names: [{ marketCode: 'de' }, { marketCode: 'at' }],
            total: 2,
        });
        expect(places(baseList('alpha'), { id: 'alpha', markets: ['de'] }).names).toEqual([]);
    });

    it('do not repeat the Store that the row names', () => {
        const alpha = baseList('alpha');
        const beta = { id: 'beta' };
        expect(places(alpha, { id: 'alpha', markets: ['alpha'] }, beta).names).toEqual([]);
        expect(places(alpha, { id: 'alpha', markets: ['de'] }, beta).names).toEqual([]);
        expect(places(alpha, { id: 'alpha', markets: ['alpha', 'at'] }, beta)).toEqual({
            unit: 'MARKETS',
            names: [{ marketCode: 'at' }],
            total: 2,
        });
    });

    it('are Stores for a price that several Stores can use', () => {
        const alpha = { id: 'alpha', markets: ['alpha'] };
        const beta = { id: 'beta', markets: ['beta', 'at', 'fr'] };
        expect(places(shared, alpha, beta)).toEqual({
            unit: 'STORES',
            names: [{ storeCode: 'alpha' }, { storeCode: 'beta' }],
            total: 2,
        });
        // A list for some Markets names them
        const limited = { ...shared, id: 'limited', code: 'limited', marketIds: ['alpha', 'at', 'fr'] };
        expect(places(limited, alpha, beta).names).toEqual([
            { storeCode: 'alpha' },
            { storeCode: 'beta', marketCode: 'at / fr' },
        ]);
    });
});

describe('the shared default', () => {
    const unused = (rows: PriceRow[], ...stores: ShopStore[]) =>
        groupVariantPrices({
            rows,
            lists: [],
            product: { kind: 'GLOBAL', storeId: null, sellerId: null },
            stores: shop(...stores),
            global: true,
        }).groups.find(({ list }) => list.id === 'shared')?.unused;

    it('is unused when every Store has its own price or no Market in the currency', () => {
        const own = price(baseList('alpha'));
        expect(unused([price(shared), own], { id: 'alpha' })).toBe(true);
        expect(unused([price(shared), own], { id: 'alpha' }, { id: 'beta', currencies: ['CHF'] })).toBe(true);
        expect(unused([price(shared), own], { id: 'alpha' }, { id: 'beta' })).toBe(false);
        expect(unused([price(shared), { ...own, remove: true }], { id: 'alpha' })).toBe(false);
    });

    it('ignores a Store without the variant, but not a paused one', () => {
        const own = price(baseList('alpha'));
        const beta = { id: 'beta', status: 'NOT_LISTED' as const };
        expect(unused([price(shared), own], { id: 'alpha' }, beta)).toBe(true);
        expect(unused([price(shared), own], { id: 'alpha' }, { ...beta, status: 'PAUSED' })).toBe(false);
        // Listed nowhere, it is the price a Store takes once it lists the variant
        expect(unused([price(shared)], beta)).toBe(false);
    });
});

describe('groupsToShowFirst', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const rows = names.map(name => price(baseList(name)));
    const groups = rows.map(({ list }, index) => ({
        list,
        indexes: [index],
        reach: { names: [], markets: [], complete: true },
        missing: false,
        unused: false,
        places: { unit: 'MARKETS' as const, names: [], total: 0 },
    }));
    const unchanged = new Set<number>();
    const shownStores = (input: typeof groups, changed: ReadonlySet<number>, manyStores = true) =>
        groupsToShowFirst(input, changed, manyStores).map(({ list }) => list.owner?.storeId);

    it('shows the first 6 regular prices', () => {
        expect(shownStores(groups, unchanged)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });

    it('gives a missing price and those that change a place before regular ones', () => {
        const withMissing = groups.map((item, index) => (index === 5 ? { ...item, missing: true } : item));
        expect(shownStores(withMissing, new Set([6, 7]))).toEqual(['a', 'b', 'c', 'f', 'g', 'h']);
    });

    it('shows every price that needs attention, also when there are more than 6', () => {
        const missing = groups.map(item => ({ ...item, missing: true }));
        expect(shownStores(missing, unchanged)).toHaveLength(8);
    });

    it('holds back a default that nobody pays, unless it changes or is the only price', () => {
        const [first, ...others] = groups.slice(0, 3);
        const withUnused = [{ ...first, unused: true }, ...others];
        expect(shownStores(withUnused, unchanged, false)).toEqual(['b', 'c']);
        expect(shownStores(withUnused, new Set([0]), false)).toEqual(['a', 'b', 'c']);
        expect(shownStores(withUnused.slice(0, 1), unchanged, false)).toEqual(['a']);
    });
});
