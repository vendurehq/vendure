import { describe, expect, it } from 'vitest';

import { sharedDefaultCode } from '../../../../common/prices/price-list-input.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import {
    columnReach,
    type EditorEntry,
    type EditorStores,
    type EditorVariant,
} from './price-editor-cells.js';
import { cellKey, type Draft } from './price-editor-drafts.js';
import {
    draftedVariantIds,
    draftHasError,
    searchFilter,
    selectionFilters,
    selectionSearch,
    storedMatch,
} from './price-editor-filters.js';

const eu = { kind: 'STORE', storeId: 'eu', sellerId: null } as const;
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
    owner: { kind: 'GLOBAL', storeId: null, sellerId: null },
    isBase: false,
    code: sharedDefaultCode('EUR'),
};
const austria: VariantPriceList = {
    ...base,
    id: 'at',
    name: 'Austria',
    isBase: false,
    code: 'at',
    marketIds: ['2'],
};

const stores: EditorStores = {
    totalItems: 1,
    items: [
        {
            id: 'eu',
            code: 'europe',
            markets: {
                totalItems: 2,
                items: [
                    { id: '1', code: 'DE', currencyCode: 'EUR', pricesIncludeTax: true },
                    { id: '2', code: 'AT', currencyCode: 'EUR', pricesIncludeTax: true },
                ],
            },
        },
    ],
};
const columns = [base, shared, austria].map(list => ({ list, reach: columnReach(list, stores, true) }));

function entry(listId: string, price: number, minQuantity = 1): EditorEntry {
    return {
        id: `${listId}-${minQuantity}`,
        updatedAt: '',
        type: 'FIXED_PRICE',
        price,
        percentage: null,
        minQuantity,
        priceListId: listId,
    };
}

function variant(entries: EditorEntry[], storeIds = ['eu']): EditorVariant & { overflow: boolean } {
    return { id: 'v1', name: 'Jacket / S', sku: 'JKT-S', storeIds, entries, overflow: false };
}

describe('storedMatch', () => {
    // OSS-2003 — Missing finds a base list without a price for a variant that a Store it reaches lists
    it('finds a missing base price, but not a variant that no Store lists', () => {
        expect(storedMatch('missing', variant([]), columns, [shared])).toBe(true);
        expect(storedMatch('missing', variant([entry('shared', 100)]), columns, [shared])).toBe(false);
        expect(storedMatch('missing', variant([], []), columns, [shared])).toBe(false);
    });

    // OSS-2003 — Overrides finds a list's own price where the variant would get the shared default
    it('finds a Store price that replaces the shared default', () => {
        const overridden = variant([entry('shared', 100), entry('eu-base', 120)]);
        expect(storedMatch('overrides', overridden, columns, [shared])).toBe(true);
        // Without a shared price, the base price replaces nothing
        expect(storedMatch('overrides', variant([entry('eu-base', 120)]), columns, [shared])).toBe(false);
        // The shared default itself, and a list that never falls back to it, override nothing
        expect(storedMatch('overrides', variant([entry('shared', 100)]), columns, [shared])).toBe(false);
        const marketPrice = variant([entry('shared', 100), entry('at', 90)]);
        expect(storedMatch('overrides', marketPrice, columns, [shared])).toBe(false);
        // A tier is not the price that replaces the shared default
        const tier = variant([entry('shared', 100), entry('eu-base', 90, 10)]);
        expect(storedMatch('overrides', tier, columns, [shared])).toBe(false);
    });

    it('matches no variant with more entries than the editor reads', () => {
        expect(storedMatch('missing', { ...variant([]), overflow: true }, columns, [shared])).toBe(false);
    });
});

describe('draftedVariantIds', () => {
    const draft = (variantId: string, value: string, listId = 'eu-base'): Draft => ({
        key: cellKey(listId, variantId),
        list: base,
        variant: { id: variantId, name: variantId, storeIds: ['eu'] },
        minQuantity: 1,
        read: undefined,
        change: { kind: 'set', type: 'FIXED_PRICE', value },
    });

    it('names each variant with a draft once, in the order of the drafts', () => {
        const drafts = [draft('b', '1'), draft('a', '2'), draft('b', '3', 'shared')];
        expect(draftedVariantIds(drafts)).toEqual(['b', 'a']);
        expect(
            draftedVariantIds(drafts, item => item.change.kind === 'set' && item.change.value === '2'),
        ).toEqual(['a']);
    });

    it('counts a value that is not a price, or a failed save, as an error', () => {
        const failures = new Map([[cellKey('eu-base', 'c'), { message: 'Stale', stale: true }]]);
        expect(draftHasError(draft('a', '12.50'), failures, 2)).toBe(false);
        expect(draftHasError(draft('b', '12,5x'), failures, 2)).toBe(true);
        expect(draftHasError(draft('c', '9'), failures, 2)).toBe(true);
        expect(draftHasError({ ...draft('d', ''), change: { kind: 'remove' } }, failures, 2)).toBe(false);
    });
});

describe('searchFilter', () => {
    it('searches the name and the SKU', () => {
        expect(searchFilter('JKT')).toEqual({
            _or: [{ name: { contains: 'JKT' } }, { sku: { contains: 'JKT' } }],
        });
    });
});

describe('selectionFilters and selectionSearch', () => {
    it('keeps the source, columns, filter, search and tier view, and not the page', () => {
        const search = {
            source: 'products:1,2',
            lists: '4,1',
            filter: 'missing',
            q: 'jacket',
            tiers: 'all',
            page: 3,
        } as const;
        const filters = selectionFilters(search);
        expect(filters.map(item => item.id)).toEqual(['source', 'lists', 'filter', 'q', 'tiers']);
        expect(selectionSearch(filters)).toEqual({ ...search, page: undefined });
    });

    // OSS-2003 — Changed and Errors follow the drafts of one session, so a selection does not keep them
    it('keeps Missing and Overrides, but not Changed or Errors', () => {
        for (const filter of ['changed', 'errors'] as const) {
            const filters = selectionFilters({ source: 'products:1', filter, q: 'jacket' });
            expect(filters.map(item => item.id)).toEqual(['source', 'q']);
            expect(selectionSearch([...filters, { id: 'filter', value: filter }]).filter).toBeUndefined();
        }
        expect(selectionFilters({ source: 'list:4', filter: 'overrides' })).toEqual([
            { id: 'source', value: 'list:4' },
            { id: 'filter', value: 'overrides' },
        ]);
    });

    // OSS-2003 — a saved selection is stored data, so it is checked like a typed URL
    it('drops what a saved selection should not hold', () => {
        const filters = [
            { id: 'source', value: 'list:7' },
            { id: 'lists', value: '1,<script>,2' },
            { id: 'filter', value: 'everything' },
            { id: 'q', value: 'jacket' },
            { id: 'page', value: 9 },
            { id: 'constructor', value: 'x' },
            null,
            'source',
        ];
        expect(selectionSearch(filters as never)).toEqual({
            source: 'list:7',
            lists: '1,2',
            filter: undefined,
            q: undefined,
            tiers: undefined,
            page: undefined,
        });
        expect(selectionSearch('nope' as never)).toEqual(selectionSearch([]));
    });
});
