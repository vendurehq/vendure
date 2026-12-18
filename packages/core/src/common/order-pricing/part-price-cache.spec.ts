import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { priceReadState, readWithFrozenPriceInputs } from './frozen-price-reads';
import { SnapshotTaxLine } from './order-price-snapshot-types';
import { cachedPriceValues, memoizedRateTaxLines } from './part-price-cache';

function part(): any {
    return {
        listPrice: 1000,
        listPriceIncludesTax: false,
        quantity: 2,
        orderPlacedQuantity: 0,
        quotedLinePrice: null,
        quotedQuantity: null,
        adjustments: [{ type: AdjustmentType.PROMOTION, amount: -100 }],
        taxLines: [{ description: 'VAT', taxRate: 20, code: 'S', amount: 0 }],
        charges: [
            { adjustmentSource: 'fee', amount: 50, amountWithTax: 60 },
            {
                adjustmentSource: 'deposit',
                amount: 30,
                amountWithTax: 32,
                taxLines: [{ description: 'Deposit VAT', taxRate: 7, amount: 2 }],
            },
        ],
    };
}

/** Each change of one pricing input, made in place where the input is in an array. */
const priceInputChanges: Array<[string, (p: any) => void]> = [
    ['listPrice', p => (p.listPrice = 1001)],
    ['listPriceIncludesTax', p => (p.listPriceIncludesTax = true)],
    ['quantity', p => (p.quantity = 3)],
    ['orderPlacedQuantity', p => (p.orderPlacedQuantity = 2)],
    ['quotedLinePrice', p => (p.quotedLinePrice = 1990)],
    ['quotedQuantity', p => (p.quotedQuantity = 2)],
    ['an adjustment amount, in place', p => (p.adjustments[0].amount = -101)],
    [
        'an adjustment type, in place',
        p => (p.adjustments[0].type = AdjustmentType.DISTRIBUTED_ORDER_PROMOTION),
    ],
    ['an added adjustment', p => p.adjustments.push({ type: AdjustmentType.PROMOTION, amount: -1 })],
    ['a removed adjustment', p => p.adjustments.pop()],
    ['a tax rate, in place', p => (p.taxLines[0].taxRate = 19)],
    ['an added tax line', p => p.taxLines.push({ description: 'City', taxRate: 1, amount: 0 })],
];

describe('cachedPriceValues', () => {
    const compute = vi.fn((p: any) => ({ listPrice: p.listPrice }));

    it('returns the same values without computing them again while the inputs are unchanged', () => {
        const p = part();
        const first = cachedPriceValues(p, compute);
        compute.mockClear();
        expect(cachedPriceValues(p, compute)).toBe(first);
        // Arrays replaced by equal ones are the same inputs.
        p.adjustments = p.adjustments.map((a: any) => ({ ...a }));
        p.taxLines = p.taxLines.map((t: any) => ({ ...t, amount: 99 }));
        expect(cachedPriceValues(p, compute)).toBe(first);
        expect(compute).not.toHaveBeenCalled();
    });

    for (const [input, change] of priceInputChanges) {
        it(`computes the values again after a change of ${input}`, () => {
            const p = part();
            const first = cachedPriceValues(p, compute);
            compute.mockClear();
            change(p);
            const second = cachedPriceValues(p, compute);
            expect(compute).toHaveBeenCalledTimes(1);
            expect(second).not.toBe(first);
            // And keeps the new values.
            expect(cachedPriceValues(p, compute)).toBe(second);
            expect(compute).toHaveBeenCalledTimes(1);
        });
    }

    it('computes the values again for another compute function', () => {
        const p = part();
        cachedPriceValues(p, compute);
        const other = vi.fn(() => ({ other: true }));
        expect(cachedPriceValues(p, other)).toEqual({ other: true });
        expect(other).toHaveBeenCalledTimes(1);
    });

    it('reads the inputs once per epoch', () => {
        const p = part();
        const order = {};
        let first: unknown;
        let insideEpoch: unknown;
        readWithFrozenPriceInputs(order, () => {
            const { epoch } = priceReadState(order);
            first = cachedPriceValues(p, compute, epoch);
            compute.mockClear();
            // A change inside the epoch breaks the contract of readWithFrozenPriceInputs, and is
            // not seen: the inputs aren't read again.
            p.listPrice = 5;
            insideEpoch = cachedPriceValues(p, compute, epoch);
        });
        expect(insideEpoch).toBe(first);
        expect(compute).not.toHaveBeenCalled();
        // A read outside that epoch sees the change.
        expect(cachedPriceValues(p, compute)).toEqual({ listPrice: 5 });
    });
});

describe('memoizedRateTaxLines', () => {
    const computeFor = (p: any) =>
        vi.fn((): SnapshotTaxLine[] =>
            p.taxLines.map((t: any) => ({ description: t.description, taxRate: t.taxRate, amount: 7 })),
        );

    /** Computes the tax lines once and sets them as the part's tax lines, as the callers do. */
    function memoized(p: any) {
        const compute = computeFor(p);
        p.taxLines = memoizedRateTaxLines(p, compute);
        compute.mockClear();
        return compute;
    }

    it('returns the tax lines it set without computing them again while the inputs are unchanged', () => {
        const p = part();
        const compute = memoized(p);
        const result = p.taxLines;
        expect(memoizedRateTaxLines(p, compute)).toBe(result);
        expect(compute).not.toHaveBeenCalled();
    });

    it('computes the tax lines again until its result is set as the tax lines', () => {
        const p = part();
        const compute = computeFor(p);
        const result = memoizedRateTaxLines(p, compute);
        // The part's tax lines still have the amounts from before.
        expect(memoizedRateTaxLines(p, compute)).not.toBe(result);
        expect(compute).toHaveBeenCalledTimes(2);
    });

    const taxInputChanges: Array<[string, (p: any) => void]> = [
        ...priceInputChanges,
        ['a tax line description, in place', p => (p.taxLines[0].description = 'GST')],
        ['a tax line code, in place', p => (p.taxLines[0].code = 'R')],
        ['a tax line amount, in place', p => (p.taxLines[0].amount = 8)],
        ['the amount of a charge taxed like the line', p => (p.charges[0].amount = 51)],
        ['the amountWithTax of a charge taxed like the line', p => (p.charges[0].amountWithTax = 61)],
        [
            'a charge taxed like the line getting its own tax lines',
            p => (p.charges[0].taxLines = [{ description: 'Fee VAT', taxRate: 7, amount: 0 }]),
        ],
        ['an added charge', p => p.charges.push({ adjustmentSource: 'x', amount: 1, amountWithTax: 1 })],
    ];
    for (const [input, change] of taxInputChanges) {
        it(`computes the tax lines again after a change of ${input}`, () => {
            const p = part();
            const compute = memoized(p);
            const result = p.taxLines;
            change(p);
            expect(memoizedRateTaxLines(p, compute)).not.toBe(result);
            expect(compute).toHaveBeenCalledTimes(1);
        });
    }

    it('ignores the amounts of a charge with its own tax lines, which are not part of the line tax', () => {
        const p = part();
        const compute = memoized(p);
        const result = p.taxLines;
        p.charges[1].amount = 40;
        p.charges[1].amountWithTax = 43;
        expect(memoizedRateTaxLines(p, compute)).toBe(result);
        expect(compute).not.toHaveBeenCalled();
    });
});
