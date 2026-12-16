import { OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import {
    idsAreEqual,
    InternalServerError,
    isGraphQlErrorResult,
    Logger,
    Order,
    orderItemsAreDelivered,
    orderItemsArePartiallyDelivered,
    orderItemsArePartiallyShipped,
    orderItemsAreShipped,
    OrderProcess,
    OrderService,
    OrderState,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';

let connection: TransactionalConnection;
let orderService: OrderService;
let requestContextService: RequestContextService;

export const multivendorOrderProcess: OrderProcess<any> = {
    init(injector) {
        connection = injector.get(TransactionalConnection);
        orderService = injector.get(OrderService);
        requestContextService = injector.get(RequestContextService);
    },

    async onTransitionStart(fromState, toState, data) {
        const { ctx, order } = data;
        if (fromState === 'AddingItems' && toState === 'ArrangingPayment') {
            for (const line of data.order.lines) {
                if (!line.shippingLineId) {
                    return 'not all lines have shipping';
                }
            }
        }

        // Aggregate orders are allowed to transition to these states without validating
        // fulfillments, since aggregate orders do not have fulfillments, but will get
        // transitioned based on the status of the sellerOrders' fulfillments.
        if (order.type !== OrderType.Aggregate) {
            if (toState === 'PartiallyShipped') {
                const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                if (!orderItemsArePartiallyShipped(orderWithFulfillments)) {
                    return `message.cannot-transition-unless-some-order-items-shipped`;
                }
            }
            if (toState === 'Shipped') {
                const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                if (!orderItemsAreShipped(orderWithFulfillments)) {
                    return `message.cannot-transition-unless-all-order-items-shipped`;
                }
            }
            if (toState === 'PartiallyDelivered') {
                const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                if (!orderItemsArePartiallyDelivered(orderWithFulfillments)) {
                    return `message.cannot-transition-unless-some-order-items-delivered`;
                }
            }
            if (toState === 'Delivered') {
                const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                if (!orderItemsAreDelivered(orderWithFulfillments)) {
                    return `message.cannot-transition-unless-all-order-items-delivered`;
                }
            }
        }
    },
    async onTransitionEnd(fromState, toState, data) {
        const { ctx, order } = data;
        if (order.type === OrderType.Seller && order.aggregateOrderId != null) {
            if (order.storeId == null) {
                throw new InternalServerError(`Order ${String(order.id)} has no Store`);
            }
            // A context of the seller Order's Store, which also holds the aggregate Order. The
            // current context may be that of the Seller's admin, which can't read or update the
            // aggregate Order.
            const storeCtx = await requestContextService.create({
                apiType: 'admin',
                store: order.storeId,
                ctx,
                req: ctx.req,
                languageCode: ctx.languageCode,
                session: ctx.session,
            });
            const aggregateOrder = await orderService.getAggregateOrder(storeCtx, order);
            if (aggregateOrder) {
                // This part is responsible for automatically updating the state of the aggregate Order
                // based on the fulfillment state of all the associated seller Orders.
                const otherSellerOrders = (
                    await orderService.getSellerOrders(storeCtx, aggregateOrder)
                ).filter(so => !idsAreEqual(so.id, order.id));

                const sellerOrderStates = [...otherSellerOrders.map(so => so.state), toState];
                let targetState: OrderState | undefined;
                if (sellerOrderStates.every(state => state === 'Shipped')) {
                    targetState = 'Shipped';
                } else if (sellerOrderStates.every(state => state === 'Delivered')) {
                    targetState = 'Delivered';
                } else if (sellerOrderStates.some(state => state === 'Delivered')) {
                    targetState = 'PartiallyDelivered';
                } else if (sellerOrderStates.some(state => state === 'Shipped')) {
                    targetState = 'PartiallyShipped';
                }
                if (targetState && targetState !== aggregateOrder.state) {
                    const result = await orderService.transitionToState(
                        storeCtx,
                        aggregateOrder.id,
                        targetState,
                    );
                    if (isGraphQlErrorResult(result)) {
                        Logger.error(
                            `Failed to transition aggregate Order ${String(aggregateOrder.id)} from "${aggregateOrder.state}" to "${targetState}": ${result.message}`,
                            'MultivendorOrderProcess',
                        );
                        throw new InternalServerError(
                            `Failed to transition aggregate Order ${String(aggregateOrder.id)} to "${targetState}": ${result.message}`,
                        );
                    }
                }
            }
        }
    },
};

async function findOrderWithFulfillments(ctx: RequestContext, id: ID): Promise<Order> {
    return await connection.getEntityOrThrow(ctx, Order, id, {
        relations: ['lines', 'fulfillments', 'fulfillments.lines', 'fulfillments.lines.fulfillment'],
    });
}
