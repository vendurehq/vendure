import { AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';

import { orderLinePriceValues, rateBasedOrderTotals, writeWorkingCopyView } from './price-arithmetic';

const rateLines = (rate: number): TaxLine[] => [{ description: 'VAT', taxRate: rate }];

describe('price-arithmetic', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it("stores the unit price of a tax-inclusive line with today's formula (RFC 6.1, 10.49 case)", () => {
        // 13 / 1.24 = 10.48..., so 10 units are 104.8, which rounds to 105. 105 / 10 rounds to 11,
        // but the unit price is 10.
        const values = orderLinePriceValues({
            listPrice: 13,
            listPriceIncludesTax: true,
            quantity: 10,
            adjustments: [],
            taxLines: rateLines(24),
        });
        expect(values.linePrice).toBe(105);
        expect(values.unitPrice).toBe(10);
    });

    it('writes the rate-based view onto a working copy, and the subTotal is the lines only', () => {
        const order = {
            lines: [
                {
                    listPrice: 1000,
                    listPriceIncludesTax: false,
                    quantity: 2,
                    adjustments: [
                        {
                            adjustmentSource: 'PROMOTION:1',
                            type: AdjustmentType.PROMOTION,
                            description: '10% off',
                            amount: -200,
                        },
                    ],
                    taxLines: rateLines(20),
                },
            ],
            shippingLines: [
                { listPrice: 500, listPriceIncludesTax: false, adjustments: [], taxLines: rateLines(20) },
            ],
            surcharges: [{ listPrice: 100, listPriceIncludesTax: false, taxLines: rateLines(20) }],
        };
        writeWorkingCopyView(order);
        expect((order.lines[0] as any).proratedLinePrice).toBe(1800);
        expect((order.lines[0] as any).proratedLinePriceWithTax).toBe(2160);
        expect((order.shippingLines[0] as any).discountedPriceWithTax).toBe(600);
        expect((order.surcharges[0] as any).priceWithTax).toBe(120);
        expect(rateBasedOrderTotals(order)).toEqual({
            subTotal: 1800,
            subTotalWithTax: 2160,
            shipping: 500,
            shippingWithTax: 600,
        });
    });
});
