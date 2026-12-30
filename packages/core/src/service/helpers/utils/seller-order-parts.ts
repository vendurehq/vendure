import { OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { OrderState } from '../order-state-machine/order-state';

/** The states of an Order of which something is shipped. */
export const FULFILLED_ORDER_STATES: OrderState[] = [
    'PartiallyShipped',
    'Shipped',
    'PartiallyDelivered',
    'Delivered',
];

/**
 * Returns the seller Order which is in charge of each line of an aggregate Order, by the ID of the
 * line. A line without an entry is the shop's own, and stays on the aggregate Order.
 *
 * Orders that were split before `OrderLine.aggregateLineId` was added have no link between the
 * lines. For those, the seller Order of the Seller of the line is in charge.
 */
export async function findSellerOrdersOfLines(
    ctx: RequestContext,
    connection: TransactionalConnection,
    aggregateOrder: { id: ID; type: OrderType },
    aggregateLines?: OrderLine[],
): Promise<Map<string, Order>> {
    const result = new Map<string, Order>();
    if (aggregateOrder.type !== OrderType.Aggregate) {
        return result;
    }
    const sellerOrders = await connection.getRepository(ctx, Order).find({
        where: { aggregateOrderId: aggregateOrder.id },
        relations: { lines: true },
    });
    const unlinked: Order[] = [];
    for (const sellerOrder of sellerOrders) {
        const linkedLines = sellerOrder.lines.filter(line => line.aggregateLineId != null);
        for (const line of linkedLines) {
            result.set(String(line.aggregateLineId), sellerOrder);
        }
        if (!linkedLines.length) {
            unlinked.push(sellerOrder);
        }
    }
    if (unlinked.length) {
        const lines =
            aggregateLines ??
            (await connection
                .getRepository(ctx, OrderLine)
                .find({ where: { order: { id: aggregateOrder.id } } }));
        for (const { id, sellerId } of lines) {
            const sellerOrder =
                sellerId != null &&
                unlinked.find(o => o.sellerId != null && idsAreEqual(o.sellerId, sellerId));
            if (sellerOrder && !result.has(String(id))) {
                result.set(String(id), sellerOrder);
            }
        }
    }
    return result;
}

/**
 * Returns the state of an Order made of several parts: the seller Orders of an aggregate Order and
 * the shop's own lines. A part of which nothing is shipped is `undefined` or has any other state.
 * A cancelled part does not count. Returns undefined if nothing is shipped.
 */
export function combineFulfilledStates(parts: Array<OrderState | undefined>): OrderState | undefined {
    const open = parts.filter(state => state !== 'Cancelled');
    if (!open.length) {
        return;
    }
    if (open.every(state => state === 'Delivered')) {
        return 'Delivered';
    }
    if (open.some(state => state === 'Delivered' || state === 'PartiallyDelivered')) {
        return 'PartiallyDelivered';
    }
    if (open.every(state => state === 'Shipped')) {
        return 'Shipped';
    }
    if (open.some(state => state === 'Shipped' || state === 'PartiallyShipped')) {
        return 'PartiallyShipped';
    }
}
