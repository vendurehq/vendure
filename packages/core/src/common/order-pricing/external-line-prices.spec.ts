import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { linePriceMap, withKeptParts } from './external-line-prices';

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

describe('withKeptParts()', () => {
    it('marks only the discounts and charges of the line price', () => {
        const part = (adjustmentSource: string, amount: number) => ({
            adjustmentSource,
            description: adjustmentSource,
            amount,
            amountWithTax: amount,
        });
        const discount = (adjustmentSource: string) => ({
            ...part(adjustmentSource, -10),
            type: AdjustmentType.PROMOTION,
        });
        const result = withKeptParts(
            {
                adjustments: [discount('PROMOTION:1'), discount('erp:ZGRP'), discount('loyalty')],
                charges: [part('erp:DEPO', 100), part('gift-wrap', 50)],
            } as any,
            {
                orderLineId: 1,
                price: 1000,
                priceIncludesTax: false,
                adjustments: [
                    {
                        adjustmentSource: 'erp:ZGRP',
                        type: AdjustmentType.PROMOTION,
                        description: '',
                        amount: -10,
                    },
                ],
                charges: [{ adjustmentSource: 'erp:DEPO', description: '', amount: 100 }],
            },
        );
        expect(result.adjustments.map(a => [a.adjustmentSource, a.keep])).toEqual([
            ['PROMOTION:1', undefined],
            ['erp:ZGRP', true],
            ['loyalty', undefined],
        ]);
        expect(result.charges.map(c => [c.adjustmentSource, c.keep])).toEqual([
            ['erp:DEPO', true],
            ['gift-wrap', undefined],
        ]);
    });
});
