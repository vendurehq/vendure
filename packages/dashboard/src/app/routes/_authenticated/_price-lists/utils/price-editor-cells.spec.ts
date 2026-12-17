import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../hooks/use-variant-price-lists.js';

import {
    columnReach,
    entrySourceColumns,
    listSourceColumns,
    missingSourceColumns,
    priceCell,
    reachLabel,
    sharedDefaultCode,
    type EditorEntry,
    type EditorStores,
    type EditorVariant,
} from './price-editor-cells.js';

const eu = { kind: 'STORE', storeId: 'eu', sellerId: null } as const;
const global = { kind: 'GLOBAL', storeId: null, sellerId: null } as const;
const base: VariantPriceList = {
    id: 'eu-base',
    name: 'EUR base',
    code: 'base-eur',
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: eu,
    isBase: true,
    marketIds: [],
    priority: 0,
    pricesIncludeTax: null,
    targets: [{ type: 'public', targetId: null }],
    enabled: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
};
const shared: VariantPriceList = {
    ...base,
    id: 'shared',
    name: 'Default EUR',
    owner: global,
    isBase: false,
    code: 'default-eur',
};
const austria: VariantPriceList = {
    ...base,
    id: 'at',
    name: 'Austria',
    isBase: false,
    code: 'austria',
    marketIds: ['2'],
};
const sale: VariantPriceList = {
    ...austria,
    id: 'sale',
    name: 'Sale',
    marketIds: [],
    percentageAdjustment: 10,
};

const stores: EditorStores = {
    totalItems: 2,
    items: [
        {
            id: 'eu',
            code: 'europe',
            markets: {
                totalItems: 3,
                items: [
                    { id: '1', code: 'DE', currencyCode: 'EUR', pricesIncludeTax: true },
                    { id: '2', code: 'AT', currencyCode: 'EUR', pricesIncludeTax: true },
                    { id: '3', code: 'CH', currencyCode: 'CHF', pricesIncludeTax: true },
                ],
            },
        },
        {
            id: 'fr',
            code: 'france',
            markets: {
                totalItems: 1,
                items: [{ id: '4', code: 'FR', currencyCode: 'EUR', pricesIncludeTax: false }],
            },
        },
    ],
};

function entry(listId: string, price: number | null, extra: Partial<EditorEntry> = {}): EditorEntry {
    return {
        id: `${listId}-entry`,
        updatedAt: '',
        type: 'FIXED_PRICE',
        price,
        percentage: null,
        minQuantity: 1,
        priceListId: listId,
        ...extra,
    };
}

function variant(entries: EditorEntry[], storeIds = ['eu']): EditorVariant {
    return { id: 'v1', name: 'Jacket / S', sku: 'JKT-S', storeIds, entries };
}

describe('columnReach and reachLabel', () => {
    it('names the Markets of a Store list', () => {
        const reach = columnReach(base, stores, false);
        expect([...reach.storeIds]).toEqual(['eu']);
        expect(reachLabel(base, reach)).toEqual({ kind: 'markets', codes: ['DE', 'AT'] });
        expect(reachLabel(austria, columnReach(austria, stores, false))).toEqual({
            kind: 'markets',
            codes: ['AT'],
        });
    });

    it('says a global list without Markets reaches every Market of its currency', () => {
        const reach = columnReach(shared, stores, true);
        expect([...reach.storeIds]).toEqual(['eu', 'fr']);
        expect(reachLabel(shared, reach)).toEqual({ kind: 'every', currencyCode: 'EUR' });
    });

    it('counts the Markets of a global list in several Stores', () => {
        const de = { ...shared, code: 'de-fr', marketIds: ['1', '4'] };
        expect(reachLabel(de, columnReach(de, stores, true))).toEqual({
            kind: 'count',
            markets: 2,
            stores: 2,
        });
    });

    it('says when a list reaches nothing, and when its reach is unknown', () => {
        const chf = { ...base, currencyCode: 'CHF', marketIds: ['9'] };
        expect(reachLabel(chf, columnReach(chf, stores, false))).toEqual({ kind: 'unknown' });
        expect(reachLabel(base, columnReach(base, undefined, false))).toEqual({ kind: 'unknown' });
        const usd = { ...base, currencyCode: 'USD' };
        expect(reachLabel(usd, columnReach(usd, stores, false))).toEqual({ kind: 'none' });
    });
});

describe('priceCell', () => {
    const baseReach = columnReach(base, stores, false);

    it('shows a stored price, zero included', () => {
        expect(priceCell(variant([entry('eu-base', 1200)]), base, baseReach, [shared])).toMatchObject({
            kind: 'price',
            amount: 1200,
        });
        expect(priceCell(variant([entry('eu-base', 0)]), base, baseReach, [shared])).toMatchObject({
            kind: 'price',
            amount: 0,
        });
    });

    it('shows a stored percentage', () => {
        const stored = entry('at', null, { type: 'PERCENTAGE_DISCOUNT', percentage: 15 });
        const reach = columnReach(austria, stores, false);
        expect(priceCell(variant([stored]), austria, reach, [shared])).toMatchObject({
            kind: 'percentage',
            percentage: 15,
        });
    });

    it('reads only the entry from quantity one', () => {
        const tier = entry('eu-base', 900, { minQuantity: 10 });
        expect(priceCell(variant([tier]), base, baseReach, []).kind).toBe('missing');
    });

    it('shows the shared default a Store base list falls back to', () => {
        expect(priceCell(variant([entry('shared', 1000)]), base, baseReach, [shared])).toEqual({
            kind: 'inherited',
            amount: 1000,
            from: shared,
        });
    });

    it('marks a base list without a price or a fallback as missing', () => {
        expect(priceCell(variant([]), base, baseReach, [shared]).kind).toBe('missing');
    });

    it('shows the list-wide adjustment of a list without an entry', () => {
        expect(priceCell(variant([]), sale, columnReach(sale, stores, false), [shared])).toEqual({
            kind: 'listWide',
            percentage: 10,
        });
    });

    it('says not set for another list without an entry', () => {
        const reach = columnReach(austria, stores, false);
        expect(priceCell(variant([entry('shared', 1000)]), austria, reach, [shared]).kind).toBe('notSet');
    });

    it('says not listed when no Store the list reaches lists the variant', () => {
        expect(priceCell(variant([], ['fr']), base, baseReach, [shared]).kind).toBe('notListed');
        expect(priceCell(variant([], []), shared, columnReach(shared, stores, true), []).kind).toBe(
            'notListed',
        );
    });

    it('keeps a stored entry of a variant that no Store lists', () => {
        expect(priceCell(variant([entry('eu-base', 500)], []), base, baseReach, []).kind).toBe('price');
    });
});

describe('default columns', () => {
    const fr: VariantPriceList = { ...base, id: 'fr-base', owner: { ...eu, storeId: 'fr' } };
    const market = (marketId: string) =>
        ({
            ...austria,
            id: `market-${marketId}`,
            code: `market-price-${marketId}-eur-incl-tax`,
            marketIds: [marketId],
        }) as VariantPriceList;

    it('opens a list with its owner base list and the shared default', () => {
        expect(listSourceColumns(austria, [fr, shared, base, austria])).toEqual(['at', 'eu-base', 'shared']);
        expect(listSourceColumns(base, [base, shared])).toEqual(['eu-base', 'shared']);
    });

    it('opens missing prices with the Store base list, the shared default and the Market lists', () => {
        const columns = missingSourceColumns({ storeId: 'eu', marketId: '2', currencyCode: 'EUR' }, [
            market('2'),
            market('1'),
            shared,
            fr,
            base,
            austria,
        ]);
        expect(columns).toEqual(['eu-base', 'shared', 'market-2']);
    });

    it('sorts the lists of selected variants like the variant page', () => {
        expect(entrySourceColumns([austria, base, shared])).toEqual(['shared', 'eu-base', 'at']);
    });

    it('names the shared default of a currency', () => {
        expect(sharedDefaultCode('USD')).toBe('default-usd');
    });
});
