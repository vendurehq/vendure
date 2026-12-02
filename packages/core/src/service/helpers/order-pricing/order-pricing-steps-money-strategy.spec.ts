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

    async function distribute(lines: OrderLine[], amount: number) {
        const reported: number[] = [];
        const deps = {
            configService: {
                orderOptions: { orderLineDiscountDistributionStrategy: { getWeight: () => 1 } },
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
