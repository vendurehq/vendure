import { OrderLineInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { In, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../../connection/scope/seller-read-scope';
import { restrictToStore } from '../../../connection/scope/store-scope';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { FulfillmentLine } from '../../../entity/order-line-reference/fulfillment-line.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { FulfillmentState } from '../fulfillment-state-machine/fulfillment-state';
import { PaymentState } from '../payment-state-machine/payment-state';
import { getReadScope } from '../scope/owner-scope';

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
export function getSellerVisibleOrderIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderIds: ID[],
): Promise<Set<string>> {
    return selectOrderIds(ctx, connection, orderIds, qb => restrictToSellerRows(qb, ctx));
}

/**
 * @description
 * Returns the stringified ids of the subset of `orderIds` which a read in the context sees (see
 * {@link restrictToVisibleOrders}): the Seller's own in a Seller context, otherwise those of the
 * context's Store, or of every Store in a global context outside the Shop API.
 *
 * @since 4.0.0
 */
export function getVisibleOrderIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderIds: ID[],
): Promise<Set<string>> {
    return selectOrderIds(ctx, connection, orderIds, qb => restrictToVisibleOrders(qb, ctx));
}

async function selectOrderIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    orderIds: ID[],
    restrict: (qb: SelectQueryBuilder<Order>) => void,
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
    restrict(qb);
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
        relations: { order: true },
        order: { id: 'ASC' },
    });
    const readStoreId = readsSellerRowsOnly(ctx) ? undefined : getReadScope(ctx).filterStoreId;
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
            : readStoreId == null || (order.storeId != null && idsAreEqual(order.storeId, readStoreId));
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
 * @description
 * Limits a query on Orders to the Orders a read in the context sees: in a Seller context, the
 * Seller's own Orders (see {@link restrictToSellerRows}); otherwise the Orders of the context's
 * Store, or of every Store in a global context outside the Shop API (see `ReadScope.filterStoreId`).
 */
export function restrictToVisibleOrders<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    ctx: RequestContext,
    alias: string = qb.alias,
): SelectQueryBuilder<T> {
    if (readsSellerRowsOnly(ctx)) {
        restrictToSellerRows(qb, ctx, alias);
        return qb;
    }
    return restrictOrdersToReadStore(qb, ctx, alias);
}

/**
 * @description
 * The Store part of {@link restrictToVisibleOrders}, for a query built by the
 * {@link ListQueryBuilder}, which limits a Seller context to the Seller's rows itself. Does nothing
 * in a Seller context.
 */
export function restrictOrdersToReadStore<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    ctx: RequestContext,
    alias: string = qb.alias,
): SelectQueryBuilder<T> {
    const storeId = readsSellerRowsOnly(ctx) ? undefined : getReadScope(ctx).filterStoreId;
    if (storeId != null) {
        // Order is not a registered Store record until its `storeId` column is NOT NULL, so the
        // ListQueryBuilder's `storeId` option does not apply yet: this filters on the column
        restrictToStore(qb, 'storeRecord', alias, storeId);
    }
    return qb;
}

/**
 * Payment, Refund, Fulfillment and OrderHistoryEntry have no scope of their own, so the parent
 * Order is the only Store and Seller boundary they have. Any operation which looks one of them up
 * by id must check that the parent Order is visible in the active scope (see
 * {@link restrictToVisibleOrders}) before it mutates state or calls out to a payment gateway,
 * otherwise a Store- or Seller-scoped administrator can act on another Store's or Seller's data.
 *
 * The error names the child entity rather than the Order, so that it cannot be used to work out
 * which Order ids exist outside the caller's scope.
 */
export async function assertOrderIsVisible(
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
    restrictToVisibleOrders(qb, ctx);
    if (!(await qb.getExists())) {
        throw new EntityNotFoundError(childEntityName, childEntityId);
    }
}
