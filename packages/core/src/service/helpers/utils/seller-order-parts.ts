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
 * Returns the ID of the line of the aggregate Order which each line of a seller Order is a copy of,
 * by the ID of the line of the seller Order.
 *
 * The lines of an Order that was split before `OrderLine.aggregateLineId` was added are matched by
 * Seller and ProductVariant, as {@link findSellerOrdersOfLines} matches its Seller. Several lines of
 * one ProductVariant are matched by the quantity and price of the placed Order, then by their order.
 */
export async function findAggregateLineIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    sellerOrder: { id: ID; aggregateOrderId?: ID | null; sellerId?: ID | null },
): Promise<Map<string, ID>> {
    const result = new Map<string, ID>();
    const { id, aggregateOrderId, sellerId } = sellerOrder;
    if (aggregateOrderId == null) {
        return result;
    }
    const findLines = (orderId: ID, ofSeller?: ID) =>
        connection.getRepository(ctx, OrderLine).find({
            where: { order: { id: orderId }, ...(ofSeller == null ? {} : { sellerId: ofSeller }) },
            order: { createdAt: 'ASC', id: 'ASC' },
        });
    const lines = await findLines(id);
    for (const line of lines) {
        if (line.aggregateLineId != null) {
            result.set(String(line.id), line.aggregateLineId);
        }
    }
    if (result.size || sellerId == null) {
        return result;
    }
    const unmatched = await findLines(aggregateOrderId, sellerId);
    const match = (line: OrderLine, isCopy: (aggregateLine: OrderLine) => boolean) => {
        const index = unmatched.findIndex(
            other => idsAreEqual(other.productVariantId, line.productVariantId) && isCopy(other),
        );
        if (index !== -1) {
            result.set(String(line.id), unmatched.splice(index, 1)[0].id);
        }
    };
    for (const line of lines) {
        match(
            line,
            other =>
                other.orderPlacedQuantity === line.orderPlacedQuantity && other.listPrice === line.listPrice,
        );
    }
    for (const line of lines.filter(({ id: lineId }) => !result.has(String(lineId)))) {
        match(line, () => true);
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
