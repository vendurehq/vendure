import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { linePriceMap } from './external-line-prices';

describe('linePriceMap()', () => {
    const erpDiscount = {
        adjustmentSource: 'erp:ZGRP',
        type: AdjustmentType.PROMOTION,
        description: 'Group scale',
        amount: -100,
    };
    const erpCharge = { adjustmentSource: 'erp:HM00', description: 'Freight', amount: 50 };
    const linePrice = (parts: object) => ({ orderLineId: 1, price: 2470, priceIncludesTax: false, ...parts });

    it('maps the line prices by OrderLine ID', () => {
        const map = linePriceMap([linePrice({}), linePrice({ orderLineId: 2 })], [1, 2, 3]);

        expect([...map.keys()]).toEqual(['1', '2']);
    });

    it.each([
        [[linePrice({}), linePrice({})], 'more than one entry for the OrderLine 1'],
        [[linePrice({ orderLineId: 'erp-10' })], 'erp-10, which is no OrderLine of the Order'],
        [[linePrice({ price: -1 })], 'non-negative integer prices'],
        [[linePrice({ price: 24.7 })], 'non-negative integer prices'],
        [
            [linePrice({ adjustments: [{ ...erpDiscount, adjustmentSource: 'PROMOTION:7' }] })],
            "a promotion's source",
        ],
        [
            [linePrice({ adjustments: [{ ...erpDiscount, type: AdjustmentType.OTHER }] })],
            'of type PROMOTION or',
        ],
        [
            [linePrice({ adjustments: [{ ...erpDiscount, amount: 10 }] })],
            'zero or negative integer adjustments',
        ],
        [
            [linePrice({ adjustments: [{ ...erpDiscount, amount: -0.5 }] })],
            'zero or negative integer adjustments',
        ],
        [[linePrice({ charges: [{ ...erpCharge, amount: -1 }] })], 'positive integer charges'],
        [[linePrice({ charges: [{ ...erpCharge, amount: 0 }] })], 'positive integer charges'],
        [
            [linePrice({ charges: [{ ...erpCharge, taxLines: [{ description: 'VAT', taxRate: NaN }] }] })],
            'non-negative tax rates',
        ],
        [
            [linePrice({ charges: [{ ...erpCharge, taxLines: [{ description: 'VAT', taxRate: -7 }] }] })],
            'non-negative tax rates',
        ],
        [[linePrice({ charges: [erpCharge, erpCharge] })], 'more than once'],
    ])('rejects invalid line prices %#', (linePrices, message) => {
        expect(() => linePriceMap(linePrices as any, [1, 2])).toThrow(message);
    });
});
