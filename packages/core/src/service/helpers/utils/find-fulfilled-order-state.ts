import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { OrderState } from '../order-state-machine/order-state';

import {
    orderItemsAreDelivered,
    orderItemsArePartiallyDelivered,
    orderItemsArePartiallyShipped,
    orderItemsAreShipped,
    orderLinesAreAllCancelled,
} from './order-utils';

/**
 * Returns the state which matches the Fulfillments of the Order, or undefined if none of its items
 * are shipped or delivered. Not exported from the package.
 */
export async function findFulfilledOrderState(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderId: ID,
): Promise<OrderState | undefined> {
    const order = await connection.getEntityOrThrow(ctx, Order, orderId, {
        relations: ['lines', 'fulfillments', 'fulfillments.lines', 'fulfillments.lines.fulfillment'],
    });
    if (orderLinesAreAllCancelled(order)) {
        // The rules below hold for "all items" of an Order without items
        return;
    }
    if (orderItemsAreDelivered(order)) {
        return 'Delivered';
    }
    if (orderItemsArePartiallyDelivered(order)) {
        return 'PartiallyDelivered';
    }
    if (orderItemsAreShipped(order)) {
        return 'Shipped';
    }
    if (orderItemsArePartiallyShipped(order)) {
        return 'PartiallyShipped';
    }
}
