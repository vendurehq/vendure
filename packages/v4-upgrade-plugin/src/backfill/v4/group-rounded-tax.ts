// Ported from @vendure/core 4.0 at 97512857e: packages/core/src/common/order-pricing/group-rounded-
// tax.ts (splitTax and largestRemainder only). Only the imports changed, and the docs tags are
// removed. Keep it in step with the v4 file, so the pre-backfill writes the values the v4 migration
// would (Linear OSS-1836).
import { SnapshotTaxLine, TaxRateLine } from './order-price-snapshot-types';

/**
 * Splits a part's tax over its tax lines by rate, by largest remainder, so the amounts add up to
 * the tax exactly (I2).
 */
export function splitTax(taxLines: readonly TaxRateLine[] | undefined, tax: number): SnapshotTaxLine[] {
    const lines = taxLines ?? [];
    if (!lines.length) {
        return [];
    }
    const totalRate = lines.reduce((total, t) => total + t.taxRate, 0);
    const exact = lines.map(t => (totalRate === 0 ? tax / lines.length : (tax * t.taxRate) / totalRate));
    const amounts = largestRemainder(exact, tax);
    return lines.map((t, i) => ({ description: t.description, taxRate: t.taxRate, amount: amounts[i] }));
}

/**
 * Rounds each value down, then gives the remaining units to the largest remainders, so the
 * results add up to `target`. Works for negative values.
 */
export function largestRemainder(exact: number[], target: number): number[] {
    const floors = exact.map(value => Math.floor(value + 1e-9));
    let remaining = target - floors.reduce((total, value) => total + value, 0);
    const order = exact
        .map((value, i) => ({ i, remainder: value - floors[i] }))
        .sort(
            (a, b) => (remaining >= 0 ? b.remainder - a.remainder : a.remainder - b.remainder) || a.i - b.i,
        );
    const result = [...floors];
    let k = 0;
    while (remaining !== 0 && order.length) {
        const { i } = order[k % order.length];
        result[i] += remaining > 0 ? 1 : -1;
        remaining += remaining > 0 ? -1 : 1;
        k++;
    }
    return result;
}
