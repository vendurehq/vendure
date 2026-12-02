import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { priceAdjustmentResolveType } from './generate-resolvers';

describe('priceAdjustmentResolveType()', () => {
    it('resolves an adjustment with a type to a Discount', () => {
        expect(
            priceAdjustmentResolveType({
                adjustmentSource: 'PROMOTION:1',
                type: AdjustmentType.PROMOTION,
                description: '10% off',
                amount: -100,
                amountWithTax: -120,
            } as { type?: unknown }),
        ).toBe('Discount');
    });

    it('resolves an adjustment without a type to a Charge', () => {
        expect(
            priceAdjustmentResolveType({
                adjustmentSource: 'DEPOSIT',
                description: 'Bottle deposit',
                amount: 25,
                amountWithTax: 25,
            } as { type?: unknown }),
        ).toBe('Charge');
    });
});
