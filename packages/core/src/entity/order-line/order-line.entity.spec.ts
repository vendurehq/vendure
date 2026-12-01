import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { defineLivePrices } from '../../service/helpers/order-pricing/order-pricing-working-copy';
import { Order } from '../order/order.entity';

import { OrderLine } from './order-line.entity';

// Spike A (OSS-1605): since v4 the price fields are stored. These tests check the same arithmetic on
// a line with live prices, as on the pricing working copy.
class LiveOrderLine extends OrderLine {
    constructor(input?: ConstructorParameters<typeof OrderLine>[0]) {
        super(input);
        defineLivePrices({ lines: [this] } as unknown as Order);
    }
}

describe('OrderLine entity', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    const distributedOrderPromotionAdjustment: Adjustment = {
        adjustmentSource: 'PROMOTION:1',
        type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
        description: 'half price',
        amount: -500,
        data: {},
    };

    const itemPromotionAdjustment: Adjustment = {
        adjustmentSource: 'PROMOTION:2',
        type: AdjustmentType.PROMOTION,
        description: '40% off',
        amount: -400,
        data: {},
    };

    it('keeps a cent-denominated quote when the unit price is between cents', () => {
        const line = new LiveOrderLine({
            quotedLinePrice: 2470,
            quotedQuantity: 20,
            quantity: 20,
            listPrice: 124,
            listPriceIncludesTax: true,
            taxLines: [],
            adjustments: [],
        });
        expect(line.unitPriceWithTax).toBe(124);
        expect(line.linePriceWithTax).toBe(2470);
    });

    // Spike A (OSS-1605): #5947 converted and rounded promotion amounts for quoted lines only.
    it('converts a promotion amount to the basis of an unquoted line, rounded once', () => {
        const line = new LiveOrderLine({
            quantity: 3,
            listPrice: 1000,
            listPriceIncludesTax: false,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [],
        });
        // A gross amount from a tax-inclusive channel: -1000 / 1.2 = -833.33
        expect(line.getAdjustmentAmount(-1000, true)).toBe(-833);
        expect(line.getAdjustmentAmount(-1000, false)).toBe(-1000);
        expect(line.getAdjustmentAmount(-12.4, false)).toBe(-12);
    });

    describe('discounts', () => {
        function createOrderLine(
            quantity: number,
            orderPlacedQuantity: number,
            adjustments: Adjustment[] = [distributedOrderPromotionAdjustment],
        ): OrderLine {
            return new LiveOrderLine({
                quantity,
                orderPlacedQuantity,
                listPrice: 1000,
                listPriceIncludesTax: true,
                taxLines: [{ description: 'vat', taxRate: 20 }],
                adjustments,
            });
        }

        it('prorates the adjustment over the placed quantity', () => {
            const line = createOrderLine(2, 2);

            expect(line.discounts[0].amountWithTax).toBe(-500);
        });

        // #5097 — a line added by an OrderModification keeps an orderPlacedQuantity of 0, so
        // cancelling it left both quantities at 0 and the division produced NaN.
        it('is zero for a cancelled line which was added after the order was placed', () => {
            const line = createOrderLine(0, 0);

            expect(line.discounts[0].amount).toBe(0);
            expect(line.discounts[0].amountWithTax).toBe(0);
        });

        // #5127 — a PROMOTION adjustment's stored amount is already scaled to the current
        // quantity, unlike DISTRIBUTED_ORDER_PROMOTION, so it must not be divided again by
        // orderPlacedQuantity.
        it('does not re-divide a PROMOTION adjustment by orderPlacedQuantity', () => {
            const line = createOrderLine(2, 20, [itemPromotionAdjustment]);

            expect(line.discounts[0].amountWithTax).toBe(-400);
        });

        // Spike A (OSS-1605, step 7): v4 stores every adjustment as a total for the current
        // quantity; a cancellation moves the cancelled units' share to the CancellationLine. The v3
        // basis (distributed shares divided by orderPlacedQuantity on read, #5127) is gone.
        // Logged in spike-a-assertions.md.
        it('reads every adjustment type as a total for the current quantity', () => {
            const line = createOrderLine(2, 20, [
                distributedOrderPromotionAdjustment,
                itemPromotionAdjustment,
            ]);

            const distributed = line.discounts.find(d => d.adjustmentSource === 'PROMOTION:1');
            const item = line.discounts.find(d => d.adjustmentSource === 'PROMOTION:2');
            expect(distributed?.amountWithTax).toBe(-500);
            expect(item?.amountWithTax).toBe(-400);
        });

        it('is zero, not NaN, for a PROMOTION adjustment on a fully-cancelled line', () => {
            const line = createOrderLine(0, 20, [itemPromotionAdjustment]);

            expect(line.discounts[0].amount).toBe(0);
            expect(line.discounts[0].amountWithTax).toBe(0);
        });
    });

    // OSS-1507: absolute tax amounts (#5974). v4 has no computing getters. Spike B (OSS-1606) ported
    // these cases to reconcileGrossAmounts() (common/order-pricing/reconcile-gross-amounts.spec.ts).
    // Retired: "derives the tax from the rate when an amount has no recorded taxable total" and
    // "derives the tax from the rate when the tax lines have no amount". In v4 every stored tax
    // line has an authoritative amount, and the backfill reads only the keys 3.9 writes.
});
