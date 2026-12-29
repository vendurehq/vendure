import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { FulfillmentLine } from '../../../entity/order-line-reference/fulfillment-line.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import { findFulfilledOrderState } from './find-fulfilled-order-state';

// The other cases are in order-shipped-before-payment.e2e-spec.ts
describe('findFulfilledOrderState()', () => {
    const findState = (order: Order) =>
        findFulfilledOrderState(
            RequestContext.empty(),
            { getEntityOrThrow: () => Promise.resolve(order) } as unknown as TransactionalConnection,
            1,
        );

    it('finds no state for an Order without items', async () => {
        expect(await findState(new Order({ lines: [], fulfillments: [] }))).toBeUndefined();
    });

    it('finds no state for an Order of which all items are cancelled', async () => {
        const fulfillment = { state: 'Shipped', lines: [] as FulfillmentLine[] };
        fulfillment.lines.push(
            new FulfillmentLine({ orderLineId: 1, quantity: 1, fulfillment: fulfillment as any }),
        );
        const order = new Order({
            lines: [new OrderLine({ id: 1, quantity: 0 })],
            fulfillments: [fulfillment as any],
        });
        expect(await findState(order)).toBeUndefined();
    });
});
