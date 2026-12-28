import { describe, expect, it } from 'vitest';

import { largestRemainder, prorate } from './largest-remainder';

/** A seeded generator, so that a failure can be reproduced. It is a 32-bit hash, so it needs bitwise operators. */
/* eslint-disable no-bitwise */
function random(seed: number) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/* eslint-enable no-bitwise */

/**
 * The proportional split by largest error: each share rounded down, then one unit at a time to the
 * share with the largest error, the earliest on a tie. `prorate()` must give the same parts.
 */
function splitByLargestError(weights: number[], amount: number): number[] {
    const totalWeight = weights.reduce((total, weight) => total + weight, 0);
    const actual = weights.map(w =>
        totalWeight === 0 ? amount / weights.length : amount * (w / totalWeight),
    );
    const rounded = actual.map(value => Math.floor(value));
    const error = actual.map((value, i) => value - rounded[i]);
    let added = rounded.reduce((total, value) => total + value, 0);
    while (added < amount) {
        let maxError = 0;
        let maxErrorIndex = -1;
        error.forEach((e, i) => {
            if (e > maxError) {
                maxError = e;
                maxErrorIndex = i;
            }
        });
        rounded[maxErrorIndex] += 1;
        error[maxErrorIndex] -= 1;
        added += 1;
    }
    return rounded;
}

describe('prorate()', () => {
    // The inputs of the order discount split: the weights of the lines, and an amount of either sign
    it('gives the parts of the split by largest error', () => {
        const next = random(42);
        for (let run = 0; run < 50000; run++) {
            const count = 1 + Math.floor(next() * 8);
            // An OrderLineDiscountDistributionStrategy may give weights that are not integers
            const fractional = next() < 0.3;
            const weights = Array.from({ length: count }, () => {
                const weight = next() < 0.15 ? 0 : next() * (next() < 0.5 ? 100 : 1_000_000);
                return fractional ? weight : Math.floor(weight);
            });
            const amount = Math.floor((next() - 0.5) * 2 * (next() < 0.5 ? 50 : 10_000_000));
            // The split by largest error gives -0 where prorate() gives 0; both are stored as 0
            const withoutNegativeZero = (parts: number[]) => parts.map(part => part + 0);
            expect([weights, amount, prorate(weights, amount)]).toEqual([
                weights,
                amount,
                withoutNegativeZero(splitByLargestError(weights, amount)),
            ]);
        }
    });
});

describe('prorate() examples', () => {
    function testProrate(weights: number[], total: number, expected: number[]) {
        expect(prorate(weights, total)).toEqual(expected);
        expect(expected.reduce((a, b) => a + b, 0)).toBe(total);
    }

    it('single weight', () => {
        testProrate([123], 300, [300]);
    });
    it('distributes positive integer', () => {
        testProrate([4000, 2000, 2000], 300, [150, 75, 75]);
    });
    it('distributes negative integer', () => {
        testProrate([4000, 2000, 2000], -300, [-150, -75, -75]);
    });
    it('handles non-neatly divisible total', () => {
        testProrate([4300, 1400, 2300], 299, [161, 52, 86]);
    });
    it('distributes over equal weights', () => {
        testProrate([1000, 1000, 1000], 299, [100, 100, 99]);
    });
    it('many weights', () => {
        testProrate([10, 20, 10, 30, 50, 20, 10, 40], 95, [5, 10, 5, 15, 25, 10, 5, 20]);
    });
    it('many weights non-neatly divisible', () => {
        testProrate([10, 20, 10, 30, 50, 20, 10, 40], 93, [5, 10, 5, 15, 24, 10, 5, 19]);
    });
    it('weights include zero', () => {
        testProrate([10, 0], 40, [40, 0]);
    });
    it('all weights are zero', () => {
        testProrate([0, 0], 10, [5, 5]);
    });
    it('all weights are zero with zero total', () => {
        testProrate([0, 0], 0, [0, 0]);
    });
    it('amount is negative', () => {
        testProrate([100, 100], -20, [-10, -10]);
    });
});

describe('largestRemainder()', () => {
    it('takes units from the smallest remainders for a target below the rounded-down values', () => {
        expect(largestRemainder([1.2, 1.7, 1.1], 2)).toEqual([1, 1, 0]);
    });
});
