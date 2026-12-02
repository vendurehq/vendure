import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { orderLinePriceValues } from '../../../common/order-pricing/price-arithmetic';
import { setConfig } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { DefaultMoneyStrategy } from '../../../config/entity/default-money-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import { distributeOrderDiscount, OrderPricingStepDeps } from './order-pricing-steps';

/** Rounds each unit, so a line price is a multiple of its quantity */
class PerUnitMoneyStrategy extends DefaultMoneyStrategy {
    round(value: number, quantity = 1): number {
        return Math.round(value) * quantity;
    }
}

// A separate file: roundMoney() keeps the MoneyStrategy it first reads
describe('distributeOrderDiscount() with a MoneyStrategy that rounds each unit', () => {
    beforeAll(async () => {
        await setConfig({ entityOptions: { moneyStrategy: new PerUnitMoneyStrategy() } });
    });

    function netLine(unitPrice: number, quantity: number) {
        return new OrderLine({
            quantity,
            orderPlacedQuantity: 0,
            listPrice: unitPrice,
            listPriceIncludesTax: false,
            proratedLinePrice: unitPrice * quantity,
            proratedLinePriceWithTax: Math.round(unitPrice * 1.2) * quantity,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [],
        });
    }

    async function distribute(lines: OrderLine[], amount: number, weights?: number[]) {
        const reported: number[] = [];
        const deps = {
            configService: {
                orderOptions: {
                    orderLineDiscountDistributionStrategy: {
                        getWeight: (_ctx: RequestContext, line: OrderLine) =>
                            weights ? weights[lines.indexOf(line)] : 1,
                    },
                },
            } as unknown as ConfigService,
            convertEveryPromotionAmount: true,
            onOrderLevelDiscount: (_: string, placed: number) => reported.push(placed),
        } as unknown as OrderPricingStepDeps;
        const discount: Adjustment = {
            adjustmentSource: 'PROMOTION:1',
            type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            description: 'order discount',
            amount,
            data: {},
        };
        await distributeOrderDiscount(
            deps,
            { channel: { pricesIncludeTax: false } } as RequestContext,
            new Order({ lines }),
            discount,
        );
        const shares = lines.map(line =>
            (line.adjustments ?? []).reduce((total, adjustment) => total + adjustment.amount, 0),
        );
        // What the line stores: the step the share makes in its rounded prorated price
        const steps = lines.map(line => {
            const values = orderLinePriceValues(line);
            return values.proratedLinePrice - values.linePrice;
        });
        return { shares, steps, reported };
    }

    it('stores each share as a step its line can make, so the shares add up to what was placed', async () => {
        // -100 on 3 units can't be stored: the line takes -99. The second line can't store the
        // -101 that the carried cent asks for either, so it takes -99 too, and 2 cents are left.
        const { shares, steps, reported } = await distribute([netLine(1000, 3), netLine(1000, 3)], -200);
        expect(shares).toEqual([-99, -99]);
        expect(steps).toEqual(shares);
        expect(reported).toEqual([-198]);
    });

    it('places the same amount whatever the order of the lines', async () => {
        // -100 each. A line of 3 units stores -99; the cents left go to the next line, and what is
        // left after the last line is offered again from the first, so the line of 1 unit takes
        // them wherever it is
        for (const [quantities, expected] of [
            [
                [3, 3, 1],
                [-99, -99, -102],
            ],
            [
                [3, 1, 3],
                [-99, -102, -99],
            ],
            [
                [1, 3, 3],
                [-102, -99, -99],
            ],
        ]) {
            const { shares, steps, reported } = await distribute(
                quantities.map(quantity => netLine(1000, quantity)),
                -300,
            );
            expect(shares, quantities.join()).toEqual(expected);
            expect(steps).toEqual(shares);
            expect(reported).toEqual([-300]);
        }
    });

    it('gives a carried cent to no line beyond its prorated price', async () => {
        // The middle line can take only its 50, so the cents carried to it go on to the last
        // line. The last cent can't be stored on a line of 3 units.
        const { shares, steps, reported } = await distribute(
            [netLine(1000, 3), netLine(50, 1), netLine(1000, 3)],
            -3000,
            [1, 5, 1],
        );
        expect(shares).toEqual([-1473, -50, -1476]);
        expect(steps).toEqual(shares);
        expect(reported).toEqual([-2999]);
    });

    it('finds the storable share of a line with a large quantity quickly', async () => {
        // 1,500,000 each can't be stored on 2,000,000 units, so the first line stores 0 and the
        // second line takes one unit of 2,000,000 cents of the 3,000,000 carried to it
        const start = Date.now();
        const { shares, steps, reported } = await distribute(
            [netLine(1000, 2_000_000), netLine(1000, 2_000_000)],
            -3_000_000,
        );
        expect(Date.now() - start).toBeLessThan(500);
        expect(shares).toEqual([0, -2_000_000]);
        expect(steps).toEqual(shares);
        expect(reported).toEqual([-2_000_000]);
    });

    it('carries the cents a line cannot store to the next line', async () => {
        // -100 each: the two lines of 3 units store -99, and the line of 1 unit takes the 2
        // carried cents as well, so the whole discount is placed
        const { shares, steps, reported } = await distribute(
            [netLine(1000, 3), netLine(1000, 3), netLine(1000, 1)],
            -300,
        );
        expect(shares).toEqual([-99, -99, -102]);
        expect(steps).toEqual(shares);
        expect(reported).toEqual([-300]);
    });
});
