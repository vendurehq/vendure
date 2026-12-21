import { describe, expect, it } from 'vitest';

import { chunk, generateAllCombinations, isClassInstance, isRecord } from './shared-utils';

describe('generateAllCombinations()', () => {
    it('works with an empty input array', () => {
        const result = generateAllCombinations([]);
        expect(result).toEqual([]);
    });

    it('works with an input of length 1', () => {
        const result = generateAllCombinations([['red', 'green', 'blue']]);
        expect(result).toEqual([['red'], ['green'], ['blue']]);
    });

    it('works with an input of length 2', () => {
        const result = generateAllCombinations([
            ['red', 'green', 'blue'],
            ['small', 'large'],
        ]);
        expect(result).toEqual([
            ['red', 'small'],
            ['red', 'large'],
            ['green', 'small'],
            ['green', 'large'],
            ['blue', 'small'],
            ['blue', 'large'],
        ]);
    });

    it('works with second array empty', () => {
        const result = generateAllCombinations([['red', 'green', 'blue'], []]);
        expect(result).toEqual([['red'], ['green'], ['blue']]);
    });
});

describe('isClassInstance()', () => {
    it('returns true for class instances', () => {
        expect(isClassInstance(new Date())).toBe(true);
        expect(isClassInstance(new Foo())).toBe(true);
        // eslint-disable-next-line no-new-wrappers
        expect(isClassInstance(new Number(1))).toBe(true);
    });

    it('returns false for not class instances', () => {
        expect(isClassInstance(Date)).toBe(false);
        expect(isClassInstance(1)).toBe(false);
        expect(isClassInstance(Number)).toBe(false);
        expect(isClassInstance({ a: 1 })).toBe(false);
        expect(isClassInstance([1, 2, 3])).toBe(false);
    });

    class Foo {}
});

describe('chunk()', () => {
    it('splits into slices of at most size, preserving order', () => {
        expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    });
    it('returns no slices for an empty array', () => {
        expect(chunk([], 3)).toEqual([]);
    });
    it('returns one slice when size exceeds the length', () => {
        expect(chunk([1, 2], 10)).toEqual([[1, 2]]);
    });
    it('rejects sizes that would never advance', () => {
        expect(() => chunk([1], 0)).toThrow(RangeError);
        expect(() => chunk([1], Infinity)).toThrow(RangeError);
    });
});

describe('isRecord()', () => {
    it('accepts plain objects and class instances', () => {
        expect(isRecord({})).toBe(true);
        expect(isRecord(new Date())).toBe(true);
    });
    it('rejects null, arrays and primitives', () => {
        for (const value of [null, undefined, [], 'a', 1, true]) {
            expect(isRecord(value)).toBe(false);
        }
    });
});
