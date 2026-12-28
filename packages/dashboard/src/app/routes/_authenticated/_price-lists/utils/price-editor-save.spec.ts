import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import { cellKey, type Draft } from './price-editor-drafts.js';
import { failedCells, saveParts } from './price-editor-save.js';

const list = (id: string, storeId: string | null): VariantPriceList => ({
    id,
    name: id,
    code: id,
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: storeId
        ? { kind: 'STORE', storeId, sellerId: null }
        : { kind: 'GLOBAL', storeId: null, sellerId: null },
    isBase: false,
    marketIds: [],
    priority: 0,
    pricesIncludeTax: null,
    targets: [],
    enabled: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
});

const stored = {
    id: 'e1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    type: 'FIXED_PRICE' as const,
    price: 100,
    percentage: null,
};

function draft(priceList: VariantPriceList, variantId: string, change: Draft['change'], read = true): Draft {
    return {
        key: cellKey(priceList.id, variantId),
        list: priceList,
        variant: { id: variantId, name: variantId, storeIds: [] },
        minQuantity: 1,
        read: read ? stored : undefined,
        change,
    };
}

const set = (value: string) => ({ kind: 'set', type: 'FIXED_PRICE', value }) as const;
const scopeOf = (d: Draft) =>
    d.list.owner?.storeId ? { kind: 'STORE', storeId: d.list.owner.storeId } : { kind: 'GLOBAL' };

describe('saveParts', () => {
    it('builds the changes with what each one expects to find', () => {
        const eu = list('eu', 'eu');
        const { parts } = saveParts(
            [
                draft(eu, '1', set('12.50')),
                draft(eu, '2', set('0'), false),
                draft(eu, '3', { kind: 'remove' }),
            ],
            scopeOf,
            2,
        );
        expect(parts).toHaveLength(1);
        expect(parts[0].input).toEqual({
            upserts: [
                {
                    priceListId: 'eu',
                    entry: { productVariantId: '1', minQuantity: 1, type: 'FIXED_PRICE', price: 1250 },
                    expected: {
                        exists: true,
                        id: 'e1',
                        updatedAt: stored.updatedAt,
                        type: 'FIXED_PRICE',
                        price: 100,
                    },
                },
                {
                    priceListId: 'eu',
                    entry: { productVariantId: '2', minQuantity: 1, type: 'FIXED_PRICE', price: 0 },
                    expected: { exists: false },
                },
            ],
            removals: [
                {
                    priceListId: 'eu',
                    productVariantId: '3',
                    minQuantity: 1,
                    expected: {
                        exists: true,
                        id: 'e1',
                        updatedAt: stored.updatedAt,
                        type: 'FIXED_PRICE',
                        price: 100,
                    },
                },
            ],
        });
        expect(parts[0].upsertKeys).toEqual([cellKey('eu', '1'), cellKey('eu', '2')]);
        expect(parts[0].removalKeys).toEqual([cellKey('eu', '3')]);
    });

    it('saves each write scope in its own parts', () => {
        const eu = list('eu', 'eu');
        const us = list('us', 'us');
        const shared = list('shared', null);
        const { parts } = saveParts(
            [
                draft(eu, '1', set('1')),
                draft(shared, '1', set('2')),
                draft(us, '1', set('3')),
                draft(eu, '2', set('4')),
            ],
            scopeOf,
            2,
        );
        expect(parts.map(part => [part.scope, part.drafts.map(d => d.key)])).toEqual([
            [{ kind: 'STORE', storeId: 'eu' }, [cellKey('eu', '1'), cellKey('eu', '2')]],
            [{ kind: 'GLOBAL' }, [cellKey('shared', '1')]],
            [{ kind: 'STORE', storeId: 'us' }, [cellKey('us', '1')]],
        ]);
    });

    it('keeps every change of a variant in one part of at most `max` changes', () => {
        const lists = ['a', 'b', 'c'].map(id => list(id, 'eu'));
        const drafts = ['1', '2', '3'].flatMap(variantId =>
            lists.map(item => draft(item, variantId, set('1'))),
        );
        const { parts } = saveParts(drafts, scopeOf, 2, 7);
        expect(parts.map(part => part.drafts.map(d => d.variant.id))).toEqual([
            ['1', '1', '1', '2', '2', '2'],
            ['3', '3', '3'],
        ]);
    });

    it('splits only a variant with more changes than a part takes', () => {
        const lists = ['a', 'b', 'c'].map(id => list(id, 'eu'));
        const { parts } = saveParts(
            lists.map(item => draft(item, '1', set('1'))),
            scopeOf,
            2,
            2,
        );
        expect(parts.map(part => part.drafts.length)).toEqual([2, 1]);
    });

    it('returns the drafts of lists the role can not write', () => {
        const eu = list('eu', 'eu');
        const { parts, denied } = saveParts([draft(eu, '1', set('1'))], () => undefined, 2);
        expect(parts).toEqual([]);
        expect(denied.map(d => d.key)).toEqual([cellKey('eu', '1')]);
    });
});

describe('failedCells', () => {
    it('maps each failure to its cell by kind and index', () => {
        const part = { upsertKeys: ['a', 'b'], removalKeys: ['c'] };
        const failure = (kind: 'UPSERT' | 'REMOVAL', index: number) =>
            ({ kind, index, code: 'ENTRY_CHANGED', message: 'Changed' }) as const;
        const cells = failedCells(part, [failure('UPSERT', 1), failure('REMOVAL', 0), failure('REMOVAL', 4)]);
        expect([...cells.keys()]).toEqual(['b', 'c']);
    });
});
