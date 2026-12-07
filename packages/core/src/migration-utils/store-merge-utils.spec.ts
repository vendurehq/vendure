import { describe, expect, it } from 'vitest';

import { freeCode, isTrue } from './store-merge-utils';

describe('freeCode()', () => {
    it('keeps a free code', () => {
        expect(freeCode(new Set(['de']), 'at', 'at')).toBe('at');
    });

    it("prefixes a taken code with the Store's code", () => {
        expect(freeCode(new Set(['base-eur']), 'base-eur', 'at')).toBe('at-base-eur');
    });

    it('numbers it when the prefixed code is taken too', () => {
        expect(freeCode(new Set(['web', 'app-web', 'app-web-2']), 'web', 'app')).toBe('app-web-3');
    });

    it('does not prefix a code twice', () => {
        expect(freeCode(new Set(['at-base-eur']), 'at-base-eur', 'at')).toBe('at-base-eur-2');
    });
});

describe('isTrue()', () => {
    it('reads the boolean of each driver', () => {
        expect([true, 1, '1', 't'].map(isTrue)).toEqual([true, true, true, true]);
        expect([false, 0, '0', 'f', null].map(isTrue)).toEqual([false, false, false, false, false]);
    });
});
