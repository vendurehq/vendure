import { describe, expect, it } from 'vitest';

import { sharedDefaultCode } from '../../../../common/prices/price-list-input.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import {
    columnCells,
    columnLoaded,
    columnReach,
    entrySourceColumns,
    listSourceColumns,
    missingSourceColumns,
    priceCell,
    reachLabel,
    tierCell,
    storedEntry,
    withDrafts,
    type EditorEntry,
    type EditorStores,
    type EditorVariant,
} from './price-editor-cells.js';
import { cellKey, type Draft } from './price-editor-drafts.js';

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

    // A list that prices a variant from quantity 10 has a price, so it is not missing or unset
    it('shows the first quantity tier of a list without a price at quantity one', () => {
        const ten = entry('eu-base', 900, { id: 'ten', minQuantity: 10 });
        const fifty = entry('eu-base', 800, { id: 'fifty', minQuantity: 50 });
        expect(priceCell(variant([fifty, ten]), base, baseReach, [])).toEqual({ kind: 'tiered', entry: ten });
        const discount = entry('at', null, { type: 'PERCENTAGE_DISCOUNT', percentage: 5, minQuantity: 5 });
        const reach = columnReach(austria, stores, false);
        expect(priceCell(variant([discount]), austria, reach, [])).toEqual({
            kind: 'tiered',
            entry: discount,
        });
    });

    it('shows what buyers get at quantity one before a later tier', () => {
        const ten = entry('eu-base', 900, { minQuantity: 10 });
        expect(priceCell(variant([ten, entry('shared', 1000)]), base, baseReach, [shared]).kind).toBe(
            'inherited',
        );
        const saleReach = columnReach(sale, stores, false);
        expect(priceCell(variant([entry('sale', 400, { minQuantity: 3 })]), sale, saleReach, []).kind).toBe(
            'listWide',
        );
    });

    it('shows the shared default a Store base list falls back to', () => {
        expect(priceCell(variant([entry('shared', 1000)]), base, baseReach, [shared])).toEqual({
            kind: 'inherited',
            amount: 1000,
            from: shared,
        });
    });

    it('marks a base list without a price, a tier or a fallback as missing', () => {
        expect(priceCell(variant([]), base, baseReach, [shared]).kind).toBe('missing');
        const empty = entry('eu-base', null, { minQuantity: 10 });
        expect(priceCell(variant([empty]), base, baseReach, [shared]).kind).toBe('missing');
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

describe('tierCell', () => {
    const baseReach = columnReach(base, stores, false);
    const ten = entry('eu-base', 900, { id: 'ten', minQuantity: 10 });
    const one = entry('eu-base', 1000, { id: 'one' });

    it("shows the list's own entry at the tier's minimum quantity", () => {
        expect(tierCell(variant([one, ten]), base, baseReach, 10)).toEqual({
            kind: 'price',
            entry: ten,
            amount: 900,
        });
        const discount = entry('at', null, { type: 'PERCENTAGE_DISCOUNT', percentage: 5, minQuantity: 5 });
        expect(tierCell(variant([discount]), austria, columnReach(austria, stores, false), 5)).toMatchObject({
            kind: 'percentage',
            percentage: 5,
        });
    });

    // OSS-2003 — buyers who order 50 get the list's tier from 10, not its price at quantity 1
    it('shows the nearest tier below a tier without its own entry', () => {
        expect(tierCell(variant([one, ten]), base, baseReach, 50)).toEqual({ kind: 'lowerTier', entry: ten });
        expect(tierCell(variant([one, ten]), base, baseReach, 5)).toEqual({ kind: 'lowerTier', entry: one });
        // An entry without a value is no tier
        const empty = entry('eu-base', null, { minQuantity: 20 });
        expect(tierCell(variant([one, empty]), base, baseReach, 20)).toEqual({
            kind: 'lowerTier',
            entry: one,
        });
    });

    it('shows the list-wide adjustment, else not set, without a tier at or below it', () => {
        const saleReach = columnReach(sale, stores, false);
        expect(tierCell(variant([]), sale, saleReach, 10)).toEqual({ kind: 'listWide', percentage: 10 });
        expect(tierCell(variant([ten]), base, baseReach, 5).kind).toBe('notSet');
        expect(tierCell(variant([entry('shared', 1000)]), base, baseReach, 10).kind).toBe('notSet');
    });

    it('says not listed when no Store the list reaches lists the variant', () => {
        expect(tierCell(variant([], ['fr']), base, baseReach, 10).kind).toBe('notListed');
        expect(tierCell(variant([ten], ['fr']), base, baseReach, 10).kind).toBe('price');
    });
});

describe('columnCells', () => {
    const baseReach = columnReach(base, stores, false);
    const rows = [
        { key: 'v1:1', minQuantity: 1, variant: { ...variant([entry('eu-base', 1200)]), overflow: false } },
        { key: 'big:1', minQuantity: 1, variant: { ...variant([]), id: 'big', overflow: true } },
    ];

    it('reads every column when the entries of every list were read', () => {
        expect(columnLoaded(base, [shared], undefined)).toBe(true);
    });

    // OSS-2003 — a column added in the picker never shows the previous columns' entries as its own
    it('shows a column as loading until the entries of its list and its shared default are read', () => {
        expect(columnLoaded(base, [shared], new Set(['eu-base']))).toBe(false);
        expect(columnLoaded(base, [shared], new Set(['shared']))).toBe(false);
        expect(columnLoaded(base, [shared], new Set(['eu-base', 'shared']))).toBe(true);
        // The shared default of another currency does not hold this column's fallback
        expect(
            columnLoaded(base, [{ ...shared, id: 'usd', currencyCode: 'USD' }], new Set(['eu-base'])),
        ).toBe(true);
        const cells = columnCells(rows, base, baseReach, [shared], new Set(['shared']));
        expect([...cells.values()].map(cell => cell.kind)).toEqual(['loading', 'loading']);
    });

    it('shows the cell of each row at its minimum quantity', () => {
        const tiered = {
            ...variant([entry('eu-base', 1200), entry('eu-base', 900, { minQuantity: 10 })]),
            overflow: false,
        };
        const cells = columnCells(
            [
                { key: 'v1:1', minQuantity: 1, variant: tiered },
                { key: 'v1:10', minQuantity: 10, variant: tiered },
                { key: 'v1:50', minQuantity: 50, variant: tiered },
            ],
            base,
            baseReach,
            [shared],
            undefined,
        );
        expect([...cells.entries()].map(([key, cell]) => [key, cell.kind])).toEqual([
            ['v1:1', 'price'],
            ['v1:10', 'price'],
            ['v1:50', 'lowerTier'],
        ]);
    });

    it('shows no price of a variant with more entries than the editor reads', () => {
        const cells = columnCells(rows, base, baseReach, [shared], new Set(['eu-base', 'shared']));
        expect(cells.get('v1:1')?.kind).toBe('price');
        expect(cells.get('big:1')?.kind).toBe('overflow');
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

describe('withDrafts', () => {
    const draft = (list: VariantPriceList, change: Draft['change']): Draft => ({
        key: cellKey(list.id, 'v1'),
        list,
        variant: { id: 'v1', name: 'Jacket / S', storeIds: [] },
        minQuantity: 1,
        read: undefined,
        change,
    });
    const drafts = (...items: Draft[]) => new Map(items.map(item => [item.key, item]));
    const reach = columnReach(base, stores, false);

    it('shows a typed price in place of the stored one', () => {
        const [shown] = withDrafts(
            [variant([entry('eu-base', 10000)])],
            drafts(draft(base, { kind: 'set', type: 'FIXED_PRICE', value: '120' })),
            2,
        );
        expect(priceCell(shown, base, reach, [shared])).toMatchObject({ kind: 'price', amount: 12000 });
    });

    it('shows what a removal falls back to, also from a changed shared default', () => {
        const [shown] = withDrafts(
            [variant([entry('eu-base', 10000), entry('shared', 9000)])],
            drafts(
                draft(base, { kind: 'remove' }),
                draft(shared, { kind: 'set', type: 'FIXED_PRICE', value: '95' }),
            ),
            2,
        );
        expect(priceCell(shown, base, reach, [shared])).toMatchObject({ kind: 'inherited', amount: 9500 });
    });

    it('keeps the stored entry under a value that is not a price', () => {
        const stored = variant([entry('eu-base', 10000)]);
        const [shown] = withDrafts(
            [stored],
            drafts(draft(base, { kind: 'set', type: 'FIXED_PRICE', value: '12x' })),
            2,
        );
        expect(priceCell(shown, base, reach, [shared])).toMatchObject({ kind: 'price', amount: 10000 });
        expect(storedEntry(stored, 'eu-base')).toMatchObject({ id: 'eu-base-entry', price: 10000 });
    });
});
