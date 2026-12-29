import { describe, expect, it } from 'vitest';

import { hasSeveralStores } from './store-rows.js';

describe('hasSeveralStores()', () => {
    it('is true with more than one Store', () => {
        expect(hasSeveralStores({ totalItems: 2 })).toBe(true);
        expect(hasSeveralStores({ totalItems: 1 })).toBe(false);
        expect(hasSeveralStores({ totalItems: 0 })).toBe(false);
    });

    it('is false until the Stores are known', () => {
        expect(hasSeveralStores(undefined)).toBe(false);
    });
});
