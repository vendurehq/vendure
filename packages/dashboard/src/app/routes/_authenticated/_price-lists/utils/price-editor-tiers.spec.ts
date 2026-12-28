import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import type { EditorEntry, EditorVariant } from './price-editor-cells.js';
import { cellKey, type Draft } from './price-editor-drafts.js';
import { editorRows, newTierError, rowKey } from './price-editor-tiers.js';

const list = (id: string) => ({ id }) as VariantPriceList;

function entry(priceListId: string, minQuantity: number): EditorEntry {
    return {
        id: `${priceListId}-${minQuantity}`,
        updatedAt: '',
        type: 'FIXED_PRICE',
        price: 100,
        percentage: null,
        minQuantity,
        priceListId,
    };
}

function variant(id: string, entries: EditorEntry[]): EditorVariant {
    return { id, name: id, sku: id, storeIds: ['eu'], entries };
}

function draft(
    variantId: string,
    listId: string,
    minQuantity: number,
    kind: 'set' | 'remove' = 'set',
): Draft {
    return {
        key: cellKey(listId, variantId, minQuantity),
        list: list(listId),
        variant: { id: variantId, name: variantId, storeIds: ['eu'] },
        minQuantity,
        change: kind === 'set' ? { kind, type: 'FIXED_PRICE', value: '1' } : { kind },
    };
}

const lists = new Set(['base', 'sale']);
const shown = (rows: ReturnType<typeof editorRows>) => rows.map(row => row.key);

describe('editorRows', () => {
    const jacket = variant('jacket', [
        entry('base', 1),
        entry('base', 10),
        entry('sale', 50),
        entry('other', 5),
    ]);
    const shirt = variant('shirt', [entry('base', 1)]);

    it('shows each variant at quantity 1, and its tiers only when they show', () => {
        const hidden = editorRows([jacket, shirt], lists, [], new Map(), () => false);
        expect(shown(hidden)).toEqual(['jacket:1', 'shirt:1']);
        // A list that is not a column adds no tier
        expect(hidden[0].tiers).toEqual([10, 50]);
        expect(hidden[1].tiers).toEqual([]);
        const open = editorRows([jacket, shirt], lists, [], new Map(), id => id === 'jacket');
        expect(shown(open)).toEqual(['jacket:1', 'jacket:10', 'jacket:50', 'shirt:1']);
    });

    // OSS-2003 — a tier whose entries are drafted for removal stays until the save, so the removals show
    it('takes the tiers of drafts and of added tiers, each once', () => {
        const rows = editorRows(
            [jacket, shirt],
            lists,
            [draft('jacket', 'sale', 10, 'remove'), draft('shirt', 'base', 20), draft('shirt', 'other', 30)],
            new Map([['shirt', new Set([20, 5])]]),
            () => true,
        );
        expect(shown(rows)).toEqual(['jacket:1', 'jacket:10', 'jacket:50', 'shirt:1', 'shirt:5', 'shirt:20']);
        expect(rows.find(row => row.key === rowKey('shirt', 20))?.tiers).toEqual([5, 20]);
    });
});

describe('newTierError', () => {
    // OSS-2003 — a list holds one entry per variant and minimum quantity, so an existing tier is refused
    it('refuses an existing tier', () => {
        expect(newTierError('10', [10])).toBe('exists');
        expect(newTierError(' 10 ', [10])).toBe('exists');
        expect(newTierError('20', [10])).toBeUndefined();
    });

    // #6467 review — quantity 1 is the variant's own row, so a tier needs 2 or more, as the field says
    it('refuses what is not a whole quantity of 2 or more', () => {
        for (const text of ['', '0', '1', '-5', '2.5', '1e3', 'ten', '2147483648', '1'.repeat(100_000)]) {
            expect(newTierError(text, [])).toBe('notAQuantity');
        }
        expect(newTierError('2', [])).toBeUndefined();
        expect(newTierError('2147483647', [])).toBeUndefined();
    });
});
