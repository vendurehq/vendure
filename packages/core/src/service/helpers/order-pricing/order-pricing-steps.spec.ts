import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import {
    distributeOrderDiscount,
    OrderPricingStepDeps,
    promotionAmountInLineBasis,
} from './order-pricing-steps';

describe('promotionAmountInLineBasis() (RFC OSS-1571 9b, #5947)', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    function unquotedLine(listPriceIncludesTax: boolean) {
        return new OrderLine({
            quantity: 3,
            listPrice: 1000,
            listPriceIncludesTax,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [],
        });
    }

    it('converts a gross amount to the basis of a net, unquoted line, rounded once', () => {
        const line = unquotedLine(false);
        // -1000 / 1.2 = -833.33
        expect(promotionAmountInLineBasis(line, -1000, true)).toBe(-833);
        // v3 leaves the amount of an unquoted line as the action returned it
        expect(line.getAdjustmentAmount(-1000, true)).toBe(-1000);
    });

    it('converts a net amount to the basis of a gross, unquoted line, rounded once', () => {
        const line = unquotedLine(true);
        // -12.4 * 1.2 = -14.88
        expect(promotionAmountInLineBasis(line, -12.4, false)).toBe(-15);
        expect(line.getAdjustmentAmount(-12.4, false)).toBe(-12.4);
    });

    it('rounds an amount already in the line basis', () => {
        expect(promotionAmountInLineBasis(unquotedLine(false), -1000, false)).toBe(-1000);
        expect(promotionAmountInLineBasis(unquotedLine(false), -12.4, false)).toBe(-12);
    });
});

describe('distributeOrderDiscount()', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    const source = 'PROMOTION:1';
    const discount = (amount: number): Adjustment => ({
        adjustmentSource: source,
        type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
        description: 'order discount',
        amount,
        data: {},
    });

    function netLine(proratedLinePrice: number) {
        return new OrderLine({
            quantity: 1,
            listPrice: proratedLinePrice,
            listPriceIncludesTax: false,
            proratedLinePrice,
            proratedLinePriceWithTax: Math.round(proratedLinePrice * 1.2),
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [],
        });
    }

    async function distribute(
        lines: OrderLine[],
        weights: number[],
        amount: number,
        pricesIncludeTax = false,
        convertEveryPromotionAmount = true,
    ) {
        const reported: number[] = [];
        const deps = {
            configService: {
                orderOptions: {
                    orderLineDiscountDistributionStrategy: {
                        getWeight: (_ctx: RequestContext, line: OrderLine) => weights[lines.indexOf(line)],
                    },
                },
            } as unknown as ConfigService,
            convertEveryPromotionAmount,
            onOrderLevelDiscount: (_: string, placed: number) => reported.push(placed),
        } as unknown as OrderPricingStepDeps;
        const ctx = { channel: { pricesIncludeTax } } as RequestContext;
        await distributeOrderDiscount(deps, ctx, new Order({ lines }), discount(amount));
        return {
            shares: lines.map(line =>
                (line.adjustments ?? []).reduce((total, adjustment) => total + adjustment.amount, 0),
            ),
            reported,
        };
    }

    it('splits by the weights when no share is capped', async () => {
        const { shares, reported } = await distribute([netLine(1000), netLine(1000)], [3, 1], -400);
        expect(shares).toEqual([-300, -100]);
        expect(reported).toEqual([-400]);
    });

    it('stores each share as a line total, without a split per unit', async () => {
        const line = netLine(1000);
        line.quantity = 4;
        await distribute([line], [1], -400);
        expect(line.adjustments).toHaveLength(1);
        expect(line.adjustments[0].amount).toBe(-400);
        expect(line.adjustments[0].data?.itemDistribution).toBeUndefined();
    });

    it('gives the part a capped line cannot take to the other lines, so the full discount is placed', async () => {
        // A weight of 9 asks the first line to take 1350 of 1500, but its prorated price is 1000
        const { shares, reported } = await distribute([netLine(1000), netLine(1000)], [9, 1], -1500);
        expect(shares).toEqual([-1000, -500]);
        expect(reported).toEqual([-1500]);
    });

    it('places what the lines can take when the discount is larger, and reports that amount', async () => {
        const { shares, reported } = await distribute([netLine(1000), netLine(500)], [9, 1], -3000);
        expect(shares).toEqual([-1000, -500]);
        expect(reported).toEqual([-1500]);
    });

    it('keeps the part a line with cancelled units cannot take with those units', async () => {
        const cancelled = netLine(0);
        cancelled.quantity = 0;
        cancelled.orderPlacedQuantity = 1;
        const { shares, reported } = await distribute([netLine(1000), cancelled], [1, 1], -400);
        expect(shares).toEqual([-200, 0]);
        expect(reported).toEqual([-200]);
    });

    function partlyCancelledLine(proratedLinePrice: number) {
        const line = netLine(proratedLinePrice);
        line.orderPlacedQuantity = 2;
        return line;
    }

    it('gives a line with cancelled units its share when it can take it', async () => {
        const { shares, reported } = await distribute(
            [partlyCancelledLine(1000), netLine(3000)],
            [2000, 3000],
            -1000,
        );
        expect(shares).toEqual([-400, -600]);
        expect(reported).toEqual([-1000]);
    });

    it('caps a line with cancelled units at its prorated price, and keeps the rest with those units', async () => {
        // The first line is asked for 1400 (its two placed units) but can take only 1000: its
        // remaining unit takes up to its price, and 400 stays with the cancelled unit
        const { shares, reported } = await distribute(
            [partlyCancelledLine(1000), netLine(3000)],
            [2000, 3000],
            -3500,
        );
        expect(shares).toEqual([-1000, -2100]);
        expect(reported).toEqual([-3100]);
    });

    it('fills lines in different rounds', async () => {
        // Round 1: 300/300/600, the first line takes 100. Round 2: 67/133 of the 200 left, the
        // second line takes 350. Round 3: the last 17 go to the third line.
        const { shares, reported } = await distribute(
            [netLine(100), netLine(350), netLine(2000)],
            [1, 1, 2],
            -1200,
        );
        expect(shares).toEqual([-100, -350, -750]);
        expect(reported).toEqual([-1200]);
    });

    it('splits odd cents over three lines so that the shares add up', async () => {
        const { shares, reported } = await distribute(
            [netLine(1000), netLine(1000), netLine(1000)],
            [1, 1, 1],
            -100,
        );
        expect(shares).toEqual([-33, -33, -34]);
        expect(reported).toEqual([-100]);
    });

    it('splits a positive amount by the weights, with no cap', async () => {
        const { shares, reported } = await distribute([netLine(100), netLine(100)], [3, 1], 400);
        expect(shares).toEqual([300, 100]);
        expect(reported).toEqual([400]);
    });

    it('keeps the amount of an unquoted line as the action returned it without convertEveryPromotionAmount', async () => {
        // -1800 gross: 1620 / 180. The first line takes 1000 and the second the remaining 800,
        // both unconverted.
        const { shares, reported } = await distribute(
            [netLine(1000), netLine(1000)],
            [9, 1],
            -1800,
            true,
            false,
        );
        expect(shares).toEqual([-1000, -800]);
        expect(reported).toEqual([-1800]);
    });

    it('gives nothing to a line that weighs 0', async () => {
        const { shares, reported } = await distribute([netLine(1000), netLine(1000)], [1, 0], -1500);
        expect(shares).toEqual([-1000, 0]);
        expect(reported).toEqual([-1000]);
    });

    it('splits equally when every line weighs 0', async () => {
        const { shares } = await distribute([netLine(1000), netLine(1000)], [0, 0], -600);
        expect(shares).toEqual([-300, -300]);
    });

    it('converts a gross discount to the basis of net lines, before and after the cap', async () => {
        // -1800 gross: 1620 / 180. The first line takes only its net 1000 (1200 gross); the
        // remaining 420 gross goes to the second line: -600 gross = -500 net.
        const { shares, reported } = await distribute([netLine(1000), netLine(1000)], [9, 1], -1800, true);
        expect(shares).toEqual([-1000, -500]);
        expect(reported).toEqual([-1500]);
    });
});
