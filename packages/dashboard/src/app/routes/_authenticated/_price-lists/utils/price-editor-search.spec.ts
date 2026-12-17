import { describe, expect, it } from 'vitest';

import {
    MAX_PRICE_COLUMNS,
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
});

describe('priceEditorLink', () => {
    it('opens the editor on a source', () => {
        expect(priceEditorLink({ kind: 'missing', marketId: '2' })).toEqual({
            to: '/price-lists/edit-prices',
            search: { source: 'missing:2' },
        });
    });
});
