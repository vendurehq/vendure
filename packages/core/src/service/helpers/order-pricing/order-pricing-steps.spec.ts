import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import {
    applyOrderItemPromotions,
    applyOrderPromotions,
    distributeOrderDiscount,
    OrderPricingStepDeps,
    promotionAmountInLineBasis,
    quotedLineAdjustmentAmount,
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
        expect(quotedLineAdjustmentAmount(line, -1000, true)).toBe(-1000);
    });

    it('converts a net amount to the basis of a gross, unquoted line, rounded once', () => {
        const line = unquotedLine(true);
        // -12.4 * 1.2 = -14.88
        expect(promotionAmountInLineBasis(line, -12.4, false)).toBe(-15);
        expect(quotedLineAdjustmentAmount(line, -12.4, false)).toBe(-12.4);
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

    function netLine(proratedLinePrice: number, taxRate = 20) {
        return new OrderLine({
            quantity: 1,
            // As on a stored line of an active order
            orderPlacedQuantity: 0,
            listPrice: proratedLinePrice,
            listPriceIncludesTax: false,
            proratedLinePrice,
            proratedLinePriceWithTax: Math.round(proratedLinePrice * (1 + taxRate / 100)),
            taxLines: [{ description: 'VAT', taxRate }],
            adjustments: [],
        });
    }

    async function distribute(
        lines: OrderLine[],
        weights: number[] | ((line: OrderLine, index: number) => number),
        amount: number,
        pricesIncludeTax = false,
        convertEveryPromotionAmount = true,
    ) {
        const reported: number[] = [];
        const deps = {
            configService: {
                orderOptions: {
                    orderLineDiscountDistributionStrategy: {
                        getWeight: (_ctx: RequestContext, line: OrderLine) =>
                            Array.isArray(weights)
                                ? weights[lines.indexOf(line)]
                                : weights(line, lines.indexOf(line)),
                    },
                },
            } as unknown as ConfigService,
            convertEveryPromotionAmount,
            onOrderLevelDiscount: (_: string, placed: number) => reported.push(placed),
        } as unknown as OrderPricingStepDeps;
        const ctx = { requireMarket: () => ({ pricesIncludeTax }) } as unknown as RequestContext;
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

    // Weights by the placed quantity: a unit weight per line times its placed units
    const byPlacedQuantity = (unitWeights: number[]) => (line: OrderLine, index: number) =>
        unitWeights[index] * (line.orderPlacedQuantity || line.quantity);
    // Weights by the current gross prorated price, as the default strategy does
    const byProratedPrice = (line: OrderLine) => (line.quantity !== 0 ? line.proratedLinePriceWithTax : 0);

    it('keeps the part a line with cancelled units cannot take with those units', async () => {
        const cancelled = netLine(1000);
        cancelled.quantity = 0;
        cancelled.orderPlacedQuantity = 1;
        cancelled.proratedLinePrice = 0;
        cancelled.proratedLinePriceWithTax = 0;
        const { shares, reported } = await distribute(
            [netLine(1000), cancelled],
            byPlacedQuantity([1, 1]),
            -400,
        );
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
            byPlacedQuantity([1000, 3000]),
            -1000,
        );
        expect(shares).toEqual([-400, -600]);
        expect(reported).toEqual([-1000]);
    });

    it('caps a line with cancelled units at its prorated price, and keeps the rest with those units', async () => {
        // The first line is asked for 1400 (its two placed units) but can take only 1000. Its
        // cancelled unit's part is 700, so the 400 it can't take stay with the cancelled unit.
        const { shares, reported } = await distribute(
            [partlyCancelledLine(1000), netLine(3000)],
            byPlacedQuantity([1000, 3000]),
            -3500,
        );
        expect(shares).toEqual([-1000, -2100]);
        expect(reported).toEqual([-3100]);
    });

    it('keeps no more with the cancelled units than they could take, so the other shares stay stable', async () => {
        // Before the cancellation: 2000 / 5500 of 7500
        const placed = netLine(2000);
        placed.quantity = 2;
        const before = await distribute([placed, netLine(10000)], byPlacedQuantity([1000, 3000]), -7500);
        expect(before.shares).toEqual([-2000, -5500]);

        // One unit of the first line is cancelled. It is asked for 3000: it takes its 1000, and
        // its cancelled unit's part (1500) is more than the unit could take (1000). So 1000 stays
        // with the cancelled unit, and the rest goes to the other line, whose share doesn't move.
        const { shares, reported } = await distribute(
            [partlyCancelledLine(1000), netLine(10000)],
            byPlacedQuantity([1000, 3000]),
            -7500,
        );
        expect(shares).toEqual([-1000, -5500]);
        expect(reported).toEqual([-6500]);
        // The order's net total doesn't go up: 12000 - 7500 before, 11000 - 6500 after
        expect(11000 + reported[0]).toBe(12000 + before.reported[0]);
    });

    it('keeps only the cut-off part with the cancelled units when it is smaller than their part', async () => {
        // The first line is asked for 1600 and takes 1000: its cut-off part (600) is less than its
        // cancelled unit's part (800), so 600 stays with that unit. The second line is capped at
        // 100. The third line takes the rest: 2000 + 300.
        const { shares, reported } = await distribute(
            [partlyCancelledLine(1000), netLine(100), netLine(10000)],
            byPlacedQuantity([1000, 500, 2500]),
            -4000,
        );
        expect(shares).toEqual([-1000, -100, -2300]);
        expect(reported).toEqual([-3400]);
    });

    it('restores the placed quantity of a line with cancelled units after the second weight', async () => {
        const line = partlyCancelledLine(1000);
        await distribute([line, netLine(3000)], byPlacedQuantity([1000, 3000]), -1000);
        expect(line.orderPlacedQuantity).toBe(2);

        const failing = partlyCancelledLine(1000);
        const failOnSecondCall = (l: OrderLine) => {
            if (l === failing && l.orderPlacedQuantity === l.quantity) {
                throw new Error('weight failed');
            }
            return 1000;
        };
        await expect(distribute([failing, netLine(3000)], failOnSecondCall, -1000)).rejects.toThrow(
            'weight failed',
        );
        expect(failing.orderPlacedQuantity).toBe(2);
    });

    it('counts a second weight that is not a number as no cancelled part', async () => {
        const reduced = partlyCancelledLine(1000);
        const weightsWithNaN = (l: OrderLine, index: number) =>
            l === reduced && l.orderPlacedQuantity === l.quantity ? NaN : [9000, 1000, 1000][index];
        const { shares, reported } = await distribute(
            [reduced, netLine(3000), netLine(3000)],
            weightsWithNaN,
            -4000,
        );
        expect(shares[0]).toBe(-1000);
        expect(shares.reduce((total, share) => total + share, 0)).toBe(-4000);
        expect(reported).toEqual([-4000]);
    });

    it('gives the other lines what a line with cancelled units cannot take when its weight has no cancelled part', async () => {
        // Gross weights 1200 / 1000 ask the first line for 1091 of a 100% discount, more than its
        // net 1000. The weight is its current price, so none of it belongs to the cancelled unit:
        // the 91 go to the second line, and the whole order is discounted.
        const { shares, reported } = await distribute(
            [partlyCancelledLine(1000), netLine(1000, 0)],
            byProratedPrice,
            -2000,
        );
        expect(shares).toEqual([-1000, -1000]);
        expect(reported).toEqual([-2000]);
    });

    it('places a full discount with one tax rate when a line has cancelled units', async () => {
        // Rounding alone asks one line for a cent more than it can take
        const reduced = netLine(165, 7);
        reduced.orderPlacedQuantity = 2;
        const lines = [reduced, netLine(1482, 7), netLine(722, 7), netLine(2588, 7)];
        const { shares, reported } = await distribute(lines, byProratedPrice, -4957);
        expect(shares).toEqual([-165, -1482, -722, -2588]);
        expect(reported).toEqual([-4957]);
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

    it('passes a positive amount on by the weights, with no cap, for the snapshot check to reject', async () => {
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

    it('places no more than the discount when a line of an active order is capped', async () => {
        // orderPlacedQuantity is 0 on every line, so no line has cancelled units
        const { shares, reported } = await distribute([netLine(1000), netLine(1000)], [9, 1], -1500);
        expect(shares).toEqual([-1000, -500]);
        expect(reported).toEqual([-1500]);
    });

    it('places no more than the discount when a modification added units to a capped line', async () => {
        const grown = netLine(2000);
        grown.quantity = 2;
        grown.orderPlacedQuantity = 1;
        const other = netLine(1000);
        other.orderPlacedQuantity = 1;
        const { shares, reported } = await distribute([grown, other], [9, 1], -2500);
        expect(shares).toEqual([-2000, -500]);
        expect(reported).toEqual([-2500]);
    });

    it('keeps no more with a fully cancelled line than its units cost at the list price', async () => {
        // The cancelled line is asked for 1500, but its one unit cost 1000: the other 500 go to
        // the first line
        const cancelled = netLine(1000);
        cancelled.quantity = 0;
        cancelled.orderPlacedQuantity = 1;
        cancelled.proratedLinePrice = 0;
        cancelled.proratedLinePriceWithTax = 0;
        const { shares, reported } = await distribute(
            [netLine(5000), cancelled],
            byPlacedQuantity([1, 3]),
            -2000,
        );
        expect(shares).toEqual([-1000, 0]);
        expect(reported).toEqual([-1000]);
    });

    it('limits a fully cancelled net line by its list price with tax in a gross Channel', async () => {
        // -2400 gross: 600 / 1800. The cancelled unit cost 1200 with tax, so 1200 stay with it and
        // the other 600 go to the first line: -1200 gross = -1000 net
        const cancelled = netLine(1000);
        cancelled.quantity = 0;
        cancelled.orderPlacedQuantity = 1;
        cancelled.proratedLinePrice = 0;
        cancelled.proratedLinePriceWithTax = 0;
        const { shares, reported } = await distribute(
            [netLine(5000), cancelled],
            byPlacedQuantity([1, 3]),
            -2400,
            true,
        );
        expect(shares).toEqual([-1000, 0]);
        expect(reported).toEqual([-1000]);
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

// OSS-1825: the promotions step owns only the adjustments of Vendure's promotions
describe('the promotions step and the discounts of a price strategy', () => {
    const adjustment = (adjustmentSource: string, type: AdjustmentType): Adjustment => ({
        adjustmentSource,
        type,
        description: adjustmentSource,
        amount: -100,
        data: {},
    });
    const erpItem = adjustment('erp:ZGRP', AdjustmentType.PROMOTION);
    const erpShare = adjustment('erp:HB00', AdjustmentType.DISTRIBUTED_ORDER_PROMOTION);
    const promotionItem = adjustment('PROMOTION:1', AdjustmentType.PROMOTION);
    const promotionShare = adjustment('PROMOTION:2', AdjustmentType.DISTRIBUTED_ORDER_PROMOTION);
    const deps = { recalculateTotals: () => undefined } as unknown as OrderPricingStepDeps;
    const ctx = { requireMarket: () => ({ pricesIncludeTax: false }) } as unknown as RequestContext;
    const orderWithAllFour = () =>
        new Order({
            lines: [new OrderLine({ adjustments: [erpItem, promotionItem, erpShare, promotionShare] })],
        });

    it('clears only the promotion adjustments before testing the item promotions', async () => {
        const order = orderWithAllFour();
        await applyOrderItemPromotions(deps, ctx, order, []);
        expect(order.lines[0].adjustments).toEqual([erpItem, erpShare]);
    });

    it('clears only the promotion shares before testing the order promotions', async () => {
        const order = orderWithAllFour();
        await applyOrderPromotions(deps, ctx, order, []);
        expect(order.lines[0].adjustments).toEqual([erpItem, promotionItem, erpShare]);
    });
});
