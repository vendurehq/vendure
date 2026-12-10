import { OrderLineInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../../connection/seller-read-scope';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { FulfillmentLine } from '../../../entity/order-line-reference/fulfillment-line.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { FulfillmentState } from '../fulfillment-state-machine/fulfillment-state';
import { PaymentState } from '../payment-state-machine/payment-state';

/**
 * Returns true if the Order total is covered by Payments in the specified state.
 */
export function orderTotalIsCovered(order: Order, state: PaymentState | PaymentState[]): boolean {
    const paymentsTotal = totalCoveredByPayments(order, state);
    return paymentsTotal >= order.totalWithTax;
}

/**
 * Whether two OrderLines are of the same offer: the same Seller, or the shop's own offer for both
 * (no Seller).
 */
export function isSameSeller(a: ID | null | undefined, b: ID | null | undefined): boolean {
    return a == null ? b == null : idsAreEqual(a, b);
}

/**
 * Returns the total amount covered by all Payments (minus any refunds)
 */
export function totalCoveredByPayments(order: Order, state?: PaymentState | PaymentState[]): number {
    const payments = state
        ? Array.isArray(state)
            ? order.payments.filter(p => state.includes(p.state))
            : order.payments.filter(p => p.state === state)
        : order.payments.filter(
              p => p.state !== 'Error' && p.state !== 'Declined' && p.state !== 'Cancelled',
          );
    let total = 0;
    for (const payment of payments) {
        const settledRefunds = payment.refunds?.filter(refund => refund.state === 'Settled') ?? [];
        const settledRefundTotal = summate(settledRefunds, 'total');
        total += payment.amount - Math.abs(settledRefundTotal);
    }
    return total;
}

/**
 * Returns true if all (non-cancelled) OrderItems are delivered.
 */
export function orderItemsAreDelivered(order: Order) {
    return (
        getOrderLinesFulfillmentStates(order).every(state => state === 'Delivered') &&
        !isOrderPartiallyFulfilled(order)
    );
}

/**
 * Returns true if at least one, but not all (non-cancelled) OrderItems are delivered.
 */
export function orderItemsArePartiallyDelivered(order: Order) {
    const states = getOrderLinesFulfillmentStates(order);
    return (
        states.some(state => state === 'Delivered') &&
        (!states.every(state => state === 'Delivered') || isOrderPartiallyFulfilled(order))
    );
}

function getOrderLinesFulfillmentStates(order: Order): Array<FulfillmentState | undefined> {
    const fulfillmentLines = getOrderFulfillmentLines(order);
    const states = unique(
        order.lines
            .filter(line => line.quantity !== 0)
            .map(line => {
                const matchingFulfillmentLines = fulfillmentLines.filter(fl =>
                    idsAreEqual(fl.orderLineId, line.id),
                );
                const totalFulfilled = summate(matchingFulfillmentLines, 'quantity');
                if (0 < totalFulfilled) {
                    return matchingFulfillmentLines.map(l => l.fulfillment.state);
                } else {
                    return undefined;
                }
            })
            .flat(),
    );
    return states;
}

/**
 * Returns true if at least one, but not all (non-cancelled) OrderItems are shipped.
 */
export function orderItemsArePartiallyShipped(order: Order) {
    const states = getOrderLinesFulfillmentStates(order);
    return (
        states.some(state => state === 'Shipped') &&
        (!states.every(state => state === 'Shipped') || isOrderPartiallyFulfilled(order))
    );
}

/**
 * Returns true if all (non-cancelled) OrderItems are shipped.
 */
export function orderItemsAreShipped(order: Order) {
    return (
        getOrderLinesFulfillmentStates(order).every(state => state === 'Shipped') &&
        !isOrderPartiallyFulfilled(order)
    );
}

/**
 * Returns true if all OrderItems in the order are cancelled
 */
export function orderLinesAreAllCancelled(order: Order) {
    return order.lines.every(line => line.quantity === 0);
}

function getOrderFulfillmentLines(order: Order): FulfillmentLine[] {
    return order.fulfillments
        .filter(f => f.state !== 'Cancelled')
        .reduce(
            (fulfillmentLines, fulfillment) => [...fulfillmentLines, ...fulfillment.lines],
            [] as FulfillmentLine[],
        );
}

/**
 * Returns true if Fulfillments exist for only some but not all of the
 * order items.
 */
function isOrderPartiallyFulfilled(order: Order) {
    const fulfillmentLines = getOrderFulfillmentLines(order);
    const lines = fulfillmentLines.reduce(
        (acc, item) => {
            acc[item.orderLineId] = (acc[item.orderLineId] || 0) + item.quantity;
            return acc;
        },
        {} as { [orderLineId: string]: number },
    );
    return order.lines.some(line => line.quantity > lines[line.id]);
}

/**
 * Returns the stringified ids of the subset of `orderIds` visible to the active Seller context,
 * applying {@link restrictToSellerRows} (matching `order.sellerId = ctx.sellerId`, and
 * `order.storeId` when the context names a Store).
 */
export async function getSellerVisibleOrderIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderIds: ID[],
): Promise<Set<string>> {
    const uniqueOrderIds = unique(orderIds);
    if (uniqueOrderIds.length === 0) {
        return new Set();
    }
    const qb = connection
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .select('order.id')
        .where('order.id IN (:...orderIds)', { orderIds: uniqueOrderIds });
    restrictToSellerRows(qb, ctx);
    const visibleOrders = await qb.getMany();
    return new Set(visibleOrders.map(o => String(o.id)));
}

export async function getOrdersFromLines(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderLinesInput: OrderLineInput[],
): Promise<Order[]> {
    // Skip the OrderLine query when no lines are requested (e.g. a shipping-only refund).
    if (orderLinesInput.length === 0) {
        return [];
    }
    const orders = new Map<ID, Order>();
    const lines = await connection.getRepository(ctx, OrderLine).find({
        where: { id: In(orderLinesInput.map(l => l.orderLineId)) },
        relations: { order: { channels: true } },
        order: { id: 'ASC' },
    });
    const sellerVisibleOrderIds =
        readsSellerRowsOnly(ctx) && lines.length > 0
            ? await getSellerVisibleOrderIds(
                  ctx,
                  connection,
                  lines.map(l => l.order.id),
              )
            : undefined;
    for (const line of lines) {
        const inputLine = orderLinesInput.find(l => idsAreEqual(l.orderLineId, line.id));
        if (!inputLine) {
            continue;
        }
        const order = line.order;
        const orderIsAccessible = sellerVisibleOrderIds
            ? sellerVisibleOrderIds.has(String(order.id))
            : order.channels.some(channel => idsAreEqual(channel.id, ctx.storeId));
        if (!orderIsAccessible) {
            // Name the line, not the Order: the caller supplied the line id, and naming the Order
            // would confirm that an Order with that id exists outside the caller's scope.
            throw new EntityNotFoundError('OrderLine', line.id);
        }
        if (!orders.has(order.id)) {
            orders.set(order.id, order);
        }
    }
    return Array.from(orders.values());
}

/**
 * Payment, Refund, Fulfillment and OrderHistoryEntry are not ChannelAware, so the parent Order is
 * the only Channel and Seller boundary they have. Any operation which looks one of them up by id
 * must check that the parent Order is visible in the active scope before it mutates state or calls
 * out to a payment gateway, otherwise a Store- or Seller-scoped administrator can act on another
 * Store's or Seller's data.
 *
 * In a Seller context (`readsSellerRowsOnly(ctx)`), the parent Order is constrained with
 * {@link restrictToSellerRows} (matching `order.sellerId = ctx.sellerId`, and `order.storeId` when
 * the context names a Store). Otherwise it must belong to the active Channel (`ctx.storeId`).
 *
 * The error names the child entity rather than the Order, so that it cannot be used to work out
 * which Order ids exist outside the caller's scope.
 */
export async function assertOrderIsInChannel(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderId: ID,
    childEntityName: string,
    childEntityId: ID,
): Promise<void> {
    const qb = connection
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .where('order.id = :orderId', { orderId });
    if (readsSellerRowsOnly(ctx)) {
        restrictToSellerRows(qb, ctx);
    } else {
        qb.innerJoin('order.channels', 'channel').andWhere('channel.id = :channelId', {
            channelId: ctx.storeId,
        });
    }
    const orderIsInChannel = await qb.getExists();
    if (!orderIsInChannel) {
        throw new EntityNotFoundError(childEntityName, childEntityId);
    }
}
