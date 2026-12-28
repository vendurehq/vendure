import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import {
    adjustedChange,
    adjustPrice,
    adjustTargets,
    readAdjustment,
    type AdjustCell,
    type AdjustMode,
} from './price-adjust.js';
import type { DraftChange } from './price-editor-drafts.js';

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

/** The price in minor units after an adjustment, or why there is none. */
const adjusted = (price: number, mode: AdjustMode, value: string, precision = 2) => {
    const read = readAdjustment({ mode, value }, precision);
    if (!read.ok) {
        return read.error;
    }
    const result = adjustPrice(price, read.adjustment);
    return result.ok ? result.price : result.error;
};

describe('adjustPrice', () => {
    it('adjusts by a percentage in whole minor units, without float drift', () => {
        expect(adjusted(1999, 'increasePercent', '5')).toBe(2099);
        // 1.00 × 1.005 = 1.005 exactly, a half cent. As floats, 100 × 1.005 is 100.49999999999999.
        expect(adjusted(100, 'increasePercent', '0.5')).toBe(101);
        expect(adjusted(1999, 'decreasePercent', '5')).toBe(1899);
        expect(adjusted(10000, 'increasePercent', '2.5')).toBe(10250);
        expect(adjusted(10000, 'increasePercent', '2,5')).toBe(10250);
        expect(adjusted(1000, 'increasePercent', '0.125')).toBe(1001);
        expect(adjusted(0, 'increasePercent', '10')).toBe(0);
    });

    it('rounds a half away from zero', () => {
        // 50 × 1.01 = 50.5 and 150 × 0.99 = 148.5
        expect(adjusted(50, 'increasePercent', '1')).toBe(51);
        expect(adjusted(150, 'decreasePercent', '1')).toBe(149);
        // 149 × 0.99 = 147.51 and 151 × 0.99 = 149.49
        expect(adjusted(149, 'decreasePercent', '1')).toBe(148);
        expect(adjusted(151, 'decreasePercent', '1')).toBe(149);
    });

    it('adjusts by an amount at the server precision', () => {
        expect(adjusted(1999, 'increaseAmount', '1')).toBe(2099);
        expect(adjusted(1999, 'decreaseAmount', '0.99')).toBe(1900);
        expect(adjusted(1999, 'decreaseAmount', '19.99')).toBe(0);
        expect(adjusted(1999, 'increaseAmount', '1', 0)).toBe(2000);
        expect(adjusted(1999, 'increaseAmount', '0.5', 3)).toBe(2499);
        expect(adjusted(1999, 'increaseAmount', '0.005')).toBe('decimals');
    });

    it('reads thousands separators as the price editor reads them', () => {
        expect(adjusted(1999, 'increaseAmount', '1,234.50')).toBe(125449);
        expect(adjusted(1999, 'increaseAmount', '1.234,50')).toBe(125449);
        expect(adjusted(1999, 'increaseAmount', '1,50')).toBe(2149);
        // At precision 2, `1,234` could be 1234 or 1.234, so it is not read
        expect(adjusted(1999, 'increaseAmount', '1,234')).toBe('notANumber');
        // A percentage has no precision: its single comma is a decimal comma
        expect(adjusted(1000, 'increasePercent', '0,125')).toBe(1001);
        // 19.99 × (1 + 10.005) = 219.98995
        expect(adjusted(1999, 'increasePercent', '1,000.5')).toBe(21999);
    });

    it('reads nothing that is not a number, and no price below zero', () => {
        expect(adjusted(1999, 'increasePercent', '')).toBe('notANumber');
        expect(adjusted(1999, 'increasePercent', '-5')).toBe('notANumber');
        expect(adjusted(1999, 'increasePercent', '5%')).toBe('notANumber');
        expect(adjusted(1999, 'increasePercent', '1.2.3')).toBe('notANumber');
        expect(adjusted(1999, 'increaseAmount', '1,23.50')).toBe('notANumber');
        expect(adjusted(1999, 'decreaseAmount', '20')).toBe('belowZero');
        expect(adjusted(1999, 'decreasePercent', '100')).toBe(0);
        // 1 × (1 - 1.4) = -0.4 rounds to 0, but the exact result is below zero
        expect(adjusted(1, 'decreasePercent', '140')).toBe('belowZero');
        expect(adjusted(Number.MAX_SAFE_INTEGER, 'increasePercent', '1')).toBe('tooLarge');
    });

    it('reads no value longer than 20 characters', () => {
        expect(adjusted(1999, 'increasePercent', '0.0000000000000000001')).toBe('notANumber');
        expect(adjusted(1999, 'increasePercent', '0.000000000000000001')).toBe(1999);
        expect(adjusted(1999, 'increaseAmount', '1,234,567,890,123.50')).toBe(123456789014349);
        expect(adjusted(1999, 'increasePercent', '1'.repeat(100_000))).toBe('notANumber');
        expect(adjusted(1999, 'increasePercent', ` ${'1'.repeat(20)} `)).toBe('tooLarge');
    });
});

describe('adjustedChange', () => {
    it('writes the price as the editor writes a stored one', () => {
        const value = (price: number, precision: number) => {
            const change = adjustedChange(price, precision);
            return change.kind === 'set' ? change.value : undefined;
        };
        expect(value(2099, 2)).toBe('20.99');
        expect(value(5, 2)).toBe('0.05');
        expect(value(0, 2)).toBe('0.00');
        expect(value(2099, 0)).toBe('2099');
        expect(value(2099, 3)).toBe('2.099');
        expect(value(Number.MAX_SAFE_INTEGER, 2)).toBe('90071992547409.91');
    });
});

describe('adjustTargets', () => {
    const fixed = (value: string): DraftChange => ({ kind: 'set', type: 'FIXED_PRICE', value });
    const cells: Record<string, AdjustCell> = {
        stored: { editable: true, content: fixed('19.99'), list: base },
        draft: { editable: true, content: fixed('1.234,50'), list: base },
        discount: {
            editable: true,
            content: { kind: 'set', type: 'PERCENTAGE_DISCOUNT', value: '10' },
            list: base,
        },
        removal: { editable: true, content: { kind: 'remove' }, list: base },
        invalid: { editable: true, content: fixed('abc'), list: base },
        empty: { editable: true, content: undefined, list: base },
        readOnly: { editable: false, content: fixed('5'), list: base },
    };

    it('takes the fixed prices, and counts every other cell as skipped', () => {
        const { targets, skipped } = adjustTargets(Object.keys(cells), key => cells[key], 2);
        expect(targets).toEqual([
            { cell: 'stored', price: 1999, currencyCode: 'EUR' },
            { cell: 'draft', price: 123450, currencyCode: 'EUR' },
        ]);
        expect(skipped).toBe(5);
    });
});
