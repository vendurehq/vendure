import { describe, expect, it } from 'vitest';

import { toCatalogItemsInput } from './catalog-item-ids.js';

describe('toCatalogItemsInput', () => {
    it('puts product ids and variant ids in their own lists', () => {
        expect(toCatalogItemsInput('product', ['1'])).toEqual({ productIds: ['1'] });
        expect(toCatalogItemsInput('variant', ['2', '3'])).toEqual({ productVariantIds: ['2', '3'] });
    });
});
