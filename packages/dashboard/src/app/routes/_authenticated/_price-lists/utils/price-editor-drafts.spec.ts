import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import {
    applyDrafts,
    cellKey,
    cellType,
    draftOf,
    dropSaved,
    MAX_UNDO_STEPS,
    noDrafts,
    parseValue,
    readValue,
    rebaseDrafts,
    redoDrafts,
    typedChange,
    undoDrafts,
    type DraftCell,
} from './price-editor-drafts.js';

const base: VariantPriceList = {
    id: 'eu-base',
    name: 'EUR base',
    code: 'base-eur',
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: { kind: 'STORE', storeId: 'eu', sellerId: null },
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
const sale: VariantPriceList = { ...base, id: 'sale', name: 'Sale', code: 'sale', isBase: false };

const stored = {
    id: 'e1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    type: 'FIXED_PRICE' as const,
    price: 10000,
    percentage: null,
};

function cell(list: VariantPriceList, variantId: string): DraftCell {
    return {
        key: cellKey(list.id, variantId),
        list,
        variant: { id: variantId, name: `Variant ${variantId}`, storeIds: [] },
        minQuantity: 1,
        read: stored,
    };
}

const set = (value: string, type: 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT' = 'FIXED_PRICE') =>
    ({ kind: 'set', type, value }) as const;

describe('parseValue', () => {
    it('reads a fixed price in minor units, zero included', () => {
        expect(parseValue(set('12.5'), base, 2)).toEqual({ ok: true, amount: 1250 });
        expect(parseValue(set('12,50'), base, 2)).toEqual({ ok: true, amount: 1250 });
        expect(parseValue(set('0'), base, 2)).toEqual({ ok: true, amount: 0 });
    });

    it('names why a value is not a price', () => {
        expect(parseValue(set(''), base, 2)).toEqual({ ok: false, error: 'notANumber' });
        expect(parseValue(set('-1'), base, 2)).toEqual({ ok: false, error: 'notANumber' });
        expect(parseValue(set('abc'), base, 2)).toEqual({ ok: false, error: 'notANumber' });
        expect(parseValue(set('1.234'), base, 2)).toEqual({ ok: false, error: 'decimals' });
    });

    it('reads thousands separators, and reads nothing it would have to guess', () => {
        const amount = (value: string, precision = 2) => parseValue(set(value), base, precision);
        // With both separators, the last one is the decimal point
        expect(amount('1,234.50')).toEqual({ ok: true, amount: 123450 });
        expect(amount('1.234,50')).toEqual({ ok: true, amount: 123450 });
        expect(amount('1,234,567.89')).toEqual({ ok: true, amount: 123456789 });
        // Several of one separator group thousands, in groups of three
        expect(amount('1,234,567')).toEqual({ ok: true, amount: 123456700 });
        expect(amount('1.234.567')).toEqual({ ok: true, amount: 123456700 });
        expect(amount('12,34.5')).toEqual({ ok: false, error: 'notANumber' });
        expect(amount('1,23,456')).toEqual({ ok: false, error: 'notANumber' });
        // One comma is a decimal comma, unless more digits follow than the money precision allows
        expect(amount('12,5')).toEqual({ ok: true, amount: 1250 });
        expect(amount('1,234')).toEqual({ ok: false, error: 'notANumber' });
        expect(amount('1,23', 3)).toEqual({ ok: true, amount: 1230 });
        expect(amount('1,2345', 4)).toEqual({ ok: true, amount: 12345 });
        // Three digits after one comma, at a precision of three or more, could be either
        expect(amount('1,234', 3)).toEqual({ ok: false, error: 'ambiguous' });
        expect(amount('1,234', 4)).toEqual({ ok: false, error: 'ambiguous' });
        // One dot is the decimal point
        expect(amount('1.234', 3)).toEqual({ ok: true, amount: 1234 });
    });

    it('reads one comma in a discount as a decimal comma, whatever the precision', () => {
        const discount = (value: string, precision: number) =>
            parseValue(set(value, 'PERCENTAGE_DISCOUNT'), sale, precision);
        expect(discount('12,5', 2)).toEqual({ ok: true, amount: 12.5 });
        expect(discount('12,5', 0)).toEqual({ ok: true, amount: 12.5 });
        expect(discount('33,333', 2)).toEqual({ ok: true, amount: 33.333 });
        expect(discount('33,333', 0)).toEqual({ ok: true, amount: 33.333 });
        expect(discount('12.5', 0)).toEqual({ ok: true, amount: 12.5 });
    });

    it('reads a long cell quickly', () => {
        const long = '1'.repeat(100_000);
        const started = performance.now();
        expect(parseValue(set(`${long}x`), base, 2)).toEqual({ ok: false, error: 'notANumber' });
        expect(parseValue(set(`${long}.5x`), base, 2)).toEqual({ ok: false, error: 'notANumber' });
        expect(parseValue(set(long), base, 2)).toEqual({ ok: false, error: 'notANumber' });
        expect(performance.now() - started).toBeLessThan(100);
    });

    it('takes a discount above 0% and at most 100%, only in a list that allows one', () => {
        expect(parseValue(set('20', 'PERCENTAGE_DISCOUNT'), sale, 2)).toEqual({ ok: true, amount: 20 });
        expect(parseValue(set('0', 'PERCENTAGE_DISCOUNT'), sale, 2)).toEqual({
            ok: false,
            error: 'percentRange',
        });
        expect(parseValue(set('101', 'PERCENTAGE_DISCOUNT'), sale, 2)).toEqual({
            ok: false,
            error: 'percentRange',
        });
        expect(parseValue(set('20', 'PERCENTAGE_DISCOUNT'), base, 2)).toEqual({
            ok: false,
            error: 'fixedOnly',
        });
    });
});

describe('typedChange', () => {
    it('makes a value with % a discount, and keeps the type of the cell otherwise', () => {
        expect(typedChange('20%', 'FIXED_PRICE')).toEqual(set('20', 'PERCENTAGE_DISCOUNT'));
        expect(typedChange(' 15 ', 'PERCENTAGE_DISCOUNT')).toEqual(set('15', 'PERCENTAGE_DISCOUNT'));
        expect(typedChange('15', 'FIXED_PRICE')).toEqual(set('15'));
    });

    it('takes the type of the draft, then of the stored entry, then a fixed price', () => {
        const discount = { ...stored, type: 'PERCENTAGE_DISCOUNT' as const, price: null, percentage: 10 };
        expect(cellType(undefined, discount)).toBe('PERCENTAGE_DISCOUNT');
        expect(cellType({ ...cell(sale, '1'), change: { kind: 'remove' } }, discount)).toBe('FIXED_PRICE');
        expect(cellType(undefined, undefined)).toBe('FIXED_PRICE');
    });
});

describe('draftOf', () => {
    it('keeps no draft for the stored value, or for a removal of nothing', () => {
        expect(draftOf(cell(base, '1'), set('100'), 2)).toBeUndefined();
        expect(draftOf(cell(base, '1'), set('100.00'), 2)).toBeUndefined();
        expect(draftOf({ ...cell(base, '1'), read: undefined }, { kind: 'remove' }, 2)).toBeUndefined();
    });

    it('keeps a changed value, a value that is not a price, and a removal of a stored entry', () => {
        expect(draftOf(cell(base, '1'), set('120'), 2)?.change).toEqual(set('120'));
        expect(draftOf(cell(base, '1'), set('12x'), 2)?.change).toEqual(set('12x'));
        expect(draftOf(cell(base, '1'), { kind: 'remove' }, 2)?.change).toEqual({ kind: 'remove' });
    });

    it('formats a stored entry as an operator types it', () => {
        expect(readValue(stored, 2)).toBe('100.00');
        expect(readValue({ ...stored, type: 'PERCENTAGE_DISCOUNT', price: null, percentage: 12.5 }, 2)).toBe(
            '12.5',
        );
    });
});

describe('undo and redo', () => {
    const one = draftOf(cell(base, '1'), set('120'), 2)!;
    const two = draftOf(cell(base, '2'), set('130'), 2)!;

    it('undoes and redoes whole actions', () => {
        const first = applyDrafts(noDrafts, [{ key: one.key, draft: one }]);
        const second = applyDrafts(first, [
            { key: two.key, draft: two },
            { key: one.key, draft: undefined },
        ]);
        expect([...second.drafts.keys()]).toEqual([two.key]);
        const undone = undoDrafts(second);
        expect([...undone.drafts.values()]).toEqual([one]);
        expect(undoDrafts(undone).drafts.size).toBe(0);
        expect(redoDrafts(undone).drafts).toEqual(second.drafts);
    });

    it('drops the redo steps on a new action, and ignores an action that changes nothing', () => {
        const first = applyDrafts(noDrafts, [{ key: one.key, draft: one }]);
        const undone = undoDrafts(first);
        expect(applyDrafts(undone, [{ key: two.key, draft: two }]).redo).toEqual([]);
        expect(applyDrafts(first, [{ key: one.key, draft: one }])).toBe(first);
    });

    it(`keeps the last ${MAX_UNDO_STEPS} steps`, () => {
        let state = noDrafts;
        for (let index = 0; index < MAX_UNDO_STEPS + 5; index++) {
            const draft = draftOf(cell(base, '1'), set(String(index + 200)), 2)!;
            state = applyDrafts(state, [{ key: draft.key, draft }]);
        }
        expect(state.undo).toHaveLength(MAX_UNDO_STEPS);
    });
});

describe('after a save', () => {
    const one = draftOf(cell(base, '1'), set('120'), 2)!;
    const two = draftOf(cell(base, '2'), set('130'), 2)!;

    it('drops the saved drafts, and forgets them in undo and redo', () => {
        const state = applyDrafts(applyDrafts(noDrafts, [{ key: one.key, draft: one }]), [
            { key: two.key, draft: two },
        ]);
        const after = dropSaved(state, new Set([one.key]));
        expect([...after.drafts.keys()]).toEqual([two.key]);
        expect(after.undo).toHaveLength(1);
        expect(undoDrafts(after).drafts.size).toBe(0);
    });

    it('puts a draft over the entry stored now, and drops one that now matches it', () => {
        const state = applyDrafts(noDrafts, [
            { key: one.key, draft: one },
            { key: two.key, draft: two },
        ]);
        const newer = { ...stored, id: 'e9', updatedAt: '2026-12-02T10:00:00.000Z', price: 11000 };
        const reads = new Map([
            [one.key, newer],
            [two.key, { ...newer, price: 13000 }],
        ]);
        const after = rebaseDrafts(state, reads, 2);
        expect(after.drafts.get(one.key)?.read).toBe(newer);
        expect(after.drafts.has(two.key)).toBe(false);
    });

    it('drops a removal when the entry is gone', () => {
        const removal = draftOf(cell(base, '1'), { kind: 'remove' }, 2)!;
        const state = applyDrafts(noDrafts, [{ key: removal.key, draft: removal }]);
        expect(rebaseDrafts(state, new Map([[removal.key, undefined]]), 2).drafts.size).toBe(0);
    });
});
