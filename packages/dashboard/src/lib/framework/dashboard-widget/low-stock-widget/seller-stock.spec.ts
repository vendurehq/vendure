import { describe, expect, it } from 'vitest';

import { getSellerVariantStock } from './seller-stock.js';

const variant = { id: '1', name: 'Mug', sku: 'MUG' };
const stockLevels = [
    { id: '1', stockOnHand: 5, stockAllocated: 1 },
    { id: '2', stockOnHand: 3, stockAllocated: 0 },
];

describe('getSellerVariantStock', () => {
    it('adds up the locations and has a variant offered in two Stores once', () => {
        expect(
            getSellerVariantStock([
                { id: '1', productVariant: variant, stockLevels },
                { id: '2', productVariant: variant, stockLevels },
            ]),
        ).toEqual([{ ...variant, stockOnHand: 8, stockAllocated: 1 }]);
    });

    it('leaves out a Listing whose variant is not readable', () => {
        expect(getSellerVariantStock([{ id: '1', productVariant: null, stockLevels: null }])).toEqual([]);
    });
});
