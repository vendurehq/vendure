import { describe, expect, it } from 'vitest';

import {
    MAX_PRICE_COLUMNS,
    MAX_SEARCH_LENGTH,
    MAX_SOURCE_IDS,
    parseIds,
    parseSource,
    priceEditorLink,
    sourceParam,
    validatePriceEditorSearch,
} from './price-editor-search.js';

describe('parseIds', () => {
    it('keeps valid ids once, in their order', () => {
        expect(parseIds('3, 1,3,abc-12,', 10)).toEqual(['3', '1', 'abc-12']);
    });

    it('drops ids that are not numbers or UUIDs', () => {
        expect(parseIds('1,<script>,2 3,a/b', 10)).toEqual(['1']);
    });

    it('caps the ids', () => {
        const ids = Array.from({ length: 150 }, (_, i) => String(i + 1));
        expect(parseIds(ids.join(','), MAX_SOURCE_IDS)).toHaveLength(MAX_SOURCE_IDS);
    });

    it('reads a number, and nothing from other values', () => {
        expect(parseIds(7, 10)).toEqual(['7']);
        expect(parseIds(undefined, 10)).toEqual([]);
        expect(parseIds(['1'], 10)).toEqual([]);
    });
});

describe('parseSource', () => {
    it('reads each kind of source', () => {
        expect(parseSource('variants:1,2')).toEqual({ kind: 'variants', ids: ['1', '2'] });
        expect(parseSource('products:5')).toEqual({ kind: 'products', ids: ['5'] });
        expect(parseSource('list:4')).toEqual({ kind: 'list', id: '4' });
        expect(parseSource('missing:2')).toEqual({ kind: 'missing', marketId: '2' });
    });

    it('rejects unknown kinds, missing ids and invalid ids', () => {
        expect(parseSource('orders:1')).toBeUndefined();
        expect(parseSource('variants:')).toBeUndefined();
        expect(parseSource('list:1,2')).toBeUndefined();
        expect(parseSource('missing')).toBeUndefined();
        expect(parseSource(12)).toBeUndefined();
    });

    it('writes back what it reads', () => {
        for (const value of ['variants:1,2', 'products:5', 'list:4', 'missing:2']) {
            const source = parseSource(value);
            expect(source && sourceParam(source)).toBe(value);
        }
    });
});

describe('validatePriceEditorSearch', () => {
    it('normalizes the source and the lists', () => {
        expect(validatePriceEditorSearch({ source: 'variants:2,2,1', lists: '4, 1,4', page: '3' })).toEqual({
            source: 'variants:2,1',
            lists: '4,1',
            page: 3,
        });
    });

    it('drops invalid values and the first page', () => {
        expect(validatePriceEditorSearch({ source: 'nope', lists: ',', page: 1 })).toEqual({
            source: undefined,
            lists: undefined,
            page: undefined,
        });
        expect(validatePriceEditorSearch({ page: 'two' }).page).toBeUndefined();
        expect(validatePriceEditorSearch({ page: 2.5 }).page).toBeUndefined();
    });

    it('caps the columns', () => {
        const lists = Array.from({ length: 30 }, (_, i) => String(i + 1)).join(',');
        expect(validatePriceEditorSearch({ lists }).lists?.split(',')).toHaveLength(MAX_PRICE_COLUMNS);
    });

    // OSS-2003 — the filter, the search and the tier view come from the URL, so each is checked
    it('keeps a known filter and the tier view, and drops anything else', () => {
        expect(validatePriceEditorSearch({ filter: 'missing', tiers: 'all' })).toMatchObject({
            filter: 'missing',
            tiers: 'all',
        });
        for (const filter of ['all', 'MISSING', 'toString', 1, ['changed'], { kind: 'errors' }]) {
            expect(validatePriceEditorSearch({ filter }).filter).toBeUndefined();
        }
        expect(validatePriceEditorSearch({ tiers: true }).tiers).toBeUndefined();
    });

    it('trims and caps the search, and keeps it only for a source that can be searched', () => {
        const products = 'products:1';
        expect(validatePriceEditorSearch({ source: products, q: '  jacket  ' }).q).toBe('jacket');
        expect(validatePriceEditorSearch({ source: 'variants:1', q: 1234 }).q).toBe('1234');
        expect(validatePriceEditorSearch({ source: products, q: '   ' }).q).toBeUndefined();
        expect(validatePriceEditorSearch({ source: products, q: { $ne: '' } }).q).toBeUndefined();
        expect(validatePriceEditorSearch({ source: products, q: 'x'.repeat(500) }).q).toHaveLength(
            MAX_SEARCH_LENGTH,
        );
        expect(validatePriceEditorSearch({ source: 'list:1', q: 'jacket' }).q).toBeUndefined();
        expect(validatePriceEditorSearch({ source: 'missing:1', q: 'jacket' }).q).toBeUndefined();
        expect(validatePriceEditorSearch({ q: 'jacket' }).q).toBeUndefined();
    });
});

describe('priceEditorLink', () => {
    it('opens the editor on a source', () => {
        expect(priceEditorLink({ kind: 'missing', marketId: '2' })).toEqual({
            to: '/price-lists/edit-prices',
            search: { source: 'missing:2' },
        });
    });

    // OSS-2005 — Edit prices on a list of another Store opens the editor in that Store
    it('opens the editor in the Store of a list', () => {
        expect(priceEditorLink({ kind: 'variants', ids: ['4'] }, '3')).toEqual({
            to: '/price-lists/edit-prices',
            search: { source: 'variants:4', store: '3' },
        });
        expect(validatePriceEditorSearch({ source: 'variants:4', store: 3 }).store).toBe('3');
        expect(validatePriceEditorSearch({ source: 'variants:4' }).store).toBeUndefined();
    });
});
