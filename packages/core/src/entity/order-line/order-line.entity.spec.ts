import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { defineLivePrices } from '../../service/helpers/order-pricing/order-pricing-working-copy';
import { getLineRefundAmount } from '../../service/helpers/utils/get-line-refund-amount';

import { Order } from '../order/order.entity';

import { OrderLine } from './order-line.entity';

// The price fields of an OrderLine are stored. These tests check the price arithmetic on a line
// with live prices, as on the pricing working copy.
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

    it('refunds the difference between the paid and retained quantities at a rounding tie', () => {
        const line = new LiveOrderLine({
            quotedLinePrice: 19190,
            cancellationLines: [{ quantity: 1, price: 959, priceWithTax: 959, createdAt: new Date(0) }],
            quotedQuantity: 20,
            quantity: 20,
            listPrice: 960,
            listPriceIncludesTax: true,
            taxLines: [],
            adjustments: [],
        });
        line.setQuantityRescalingAdjustments(19);
        expect(line.linePriceWithTax).toBe(18231);
        expect(getLineRefundAmount(line, 1, 0)).toBe(959);
        expect(getLineRefundAmount(line, 19, 1)).toBe(18231);
    });

    it('applies tax and discounts to the remaining quoted units', () => {
        const line = new LiveOrderLine({
            quotedLinePrice: 19190,
            quotedQuantity: 20,
            quantity: 20,
            orderPlacedQuantity: 20,
            listPrice: 960,
            listPriceIncludesTax: false,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [{ ...itemPromotionAdjustment, amount: -1919 }],
        });
        expect(line.linePriceWithTax).toBe(23028);
        expect(line.discountedLinePrice).toBe(17271);
        expect(line.proratedLinePriceWithTax).toBe(20725);
        expect(line.getRefundPriceParts()).toEqual([{ priceWithTax: 20725, quantity: 20 }]);
        line.setQuantityRescalingAdjustments(7);
        line.setQuantityRescalingAdjustments(0);
        expect(line.proratedLinePriceWithTax).toBe(0);
        expect(line.getRefundPriceParts()).toEqual([]);
    });

    it('does not report a negative total when a full quoted discount is rescaled', () => {
        const line = new LiveOrderLine({
            quotedLinePrice: 101,
            quotedQuantity: 20,
            quantity: 20,
            listPrice: 5,
            listPriceIncludesTax: false,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [{ ...itemPromotionAdjustment, amount: -101 }],
        });
        line.setQuantityRescalingAdjustments(11);
        expect(line.discountedLinePrice).toBe(0);
        expect(line.discountedLinePriceWithTax).toBe(0);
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

        // A stored adjustment is a total for the current quantity: a cancellation rescales it.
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

    describe('setQuantityRescalingAdjustments()', () => {
        function createOrderLine(quantity: number, adjustments: Adjustment[]): OrderLine {
            return new LiveOrderLine({
                quantity,
                orderPlacedQuantity: quantity,
                listPrice: 2975,
                listPriceIncludesTax: true,
                taxLines: [{ description: 'vat', taxRate: 20 }],
                adjustments,
            });
        }

        it('scales every adjustment to the new quantity', () => {
            const line = createOrderLine(20, [
                { ...itemPromotionAdjustment, amount: -29750 },
                { ...distributedOrderPromotionAdjustment, amount: -500 },
            ]);

            line.setQuantityRescalingAdjustments(2);

            expect(line.quantity).toBe(2);
            expect(line.adjustments.find(a => a.type === AdjustmentType.PROMOTION)?.amount).toBe(-2975);
            expect(
                line.adjustments.find(a => a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION)?.amount,
            ).toBe(-50);
        });

        it('scales the gross amount of a stored adjustment too', () => {
            const line = createOrderLine(20, [
                { ...itemPromotionAdjustment, amount: -24792, amountWithTax: -29750 } as Adjustment,
            ]);

            line.setQuantityRescalingAdjustments(2);

            expect(line.adjustments[0]).toMatchObject({ amount: -2479, amountWithTax: -2975 });
        });

        // A fully cancelled line reads as zero-discount either way, so zeroing the stored amounts
        // would only destroy the record of the discount that had applied.
        it('leaves the adjustments intact when the line is fully cancelled', () => {
            const line = createOrderLine(20, [{ ...itemPromotionAdjustment, amount: -29750 }]);

            line.setQuantityRescalingAdjustments(0);

            expect(line.quantity).toBe(0);
            expect(line.adjustments[0].amount).toBe(-29750);
        });
    });
});
