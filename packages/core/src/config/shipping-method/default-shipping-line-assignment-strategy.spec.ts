import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { setConfig } from '../config-helpers';

import { DefaultShippingLineAssignmentStrategy } from './default-shipping-line-assignment-strategy';

/**
 * Unit tests for the DefaultShippingLineAssignmentStrategy, which assigns every
 * OrderLine of the order to the given ShippingLine (the common single-shipping-
 * method scenario). The `ctx` and `shippingLine` arguments do not affect the
 * result, so partitioning is over the order's line set.
 */
describe('DefaultShippingLineAssignmentStrategy', () => {
    const strategy = new DefaultShippingLineAssignmentStrategy();
    const ctx = {} as RequestContext;
    const shippingLine = {} as ShippingLine;

    it('assigns all of the order lines to the shipping line', async () => {
        const lines = [new OrderLine({ id: 'l1' }), new OrderLine({ id: 'l2' })];
        const order = new Order({ lines });

        const result = await strategy.assignShippingLineToOrderLines(ctx, shippingLine, order);

        expect(result).toEqual(lines);
    });

    it('returns an empty array when the order has no lines', async () => {
        const order = new Order({ lines: [] });

        const result = await strategy.assignShippingLineToOrderLines(ctx, shippingLine, order);

        expect(result).toEqual([]);
    });

    describe('with the lines of Sellers', () => {
        beforeAll(async () => {
            await setConfig({});
        });
        const shopLine = new OrderLine({ id: 'shop', sellerId: null });
        const acmeLine = new OrderLine({ id: 'acme', sellerId: 7 });
        const boltLine = new OrderLine({ id: 'bolt', sellerId: 8 });
        const order = new Order({ lines: [shopLine, acmeLine, boltLine] });
        const assign = (method: Partial<ShippingMethod>) =>
            strategy.assignShippingLineToOrderLines(
                ctx,
                new ShippingLine({ shippingMethod: new ShippingMethod(method) }),
                order,
            );

        it("assigns a Store's method the shop's own lines", async () => {
            expect(await assign({ ownerStoreId: 1, ownerSellerId: null, availableToSellers: false })).toEqual(
                [shopLine],
            );
        });

        it("assigns a Store's method available to Sellers every line", async () => {
            expect(await assign({ ownerStoreId: 1, ownerSellerId: null, availableToSellers: true })).toEqual([
                shopLine,
                acmeLine,
                boltLine,
            ]);
        });

        it("assigns a Seller's method that Seller's lines", async () => {
            expect(await assign({ ownerStoreId: null, ownerSellerId: 7 })).toEqual([acmeLine]);
        });
    });
});
