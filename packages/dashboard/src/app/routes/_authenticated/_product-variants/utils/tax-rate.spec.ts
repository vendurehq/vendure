import { describe, expect, it } from 'vitest';

import { getTaxRate } from './tax-rate.js';

const rate = {
    enabled: true,
    value: 20,
    zone: { id: 'zone-1' },
    category: { id: 'standard' },
    customerGroup: null,
};
const rates = {
    totalItems: 2,
    items: [rate, { ...rate, value: 5, zone: { id: 'zone-2' } }],
};

// OSS-1512 — the variant page showed 0% tax until the tax rates loaded
describe('getTaxRate', () => {
    it('matches the selected Market zone and category, including an explicit zero', () => {
        expect(getTaxRate(rates, 'zone-2', 'standard')).toBe(5);
        const zero = { items: [{ ...rate, value: 0 }], totalItems: 1 };
        expect(getTaxRate(zero, 'zone-1', 'standard')).toBe(0);
    });

    it('does not infer a rate from missing or incomplete data', () => {
        expect(getTaxRate(undefined, 'zone-1', 'standard')).toBeUndefined();
        expect(getTaxRate(rates, undefined, 'standard')).toBeUndefined();
        expect(getTaxRate(rates, 'zone-1', undefined)).toBeUndefined();
        expect(getTaxRate(rates, 'zone-1', 'reduced')).toBeUndefined();
        expect(getTaxRate({ ...rates, totalItems: 3 }, 'zone-1', 'standard')).toBeUndefined();
    });

    it('requires a single enabled rate for a general customer', () => {
        for (const items of [
            [rate, rate],
            [{ ...rate, enabled: false }],
            [{ ...rate, customerGroup: { id: 'wholesale' } }],
            [{ ...rate, zone: null }],
        ]) {
            expect(getTaxRate({ items, totalItems: items.length }, 'zone-1', 'standard')).toBeUndefined();
        }
    });
});
