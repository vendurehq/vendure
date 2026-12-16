import { OrderType } from '@vendure/common/lib/generated-types';
import {
    idsAreEqual,
    InternalServerError,
    isGraphQlErrorResult,
    Logger,
    OrderProcess,
    OrderService,
    OrderState,
    RequestContextService,
} from '@vendure/core';

let orderService: OrderService;
let requestContextService: RequestContextService;

export const multivendorOrderProcess: OrderProcess<any> = {
    init(injector) {
        orderService = injector.get(OrderService);
        requestContextService = injector.get(RequestContextService);
    },

    onTransitionStart(fromState, toState, data) {
        if (fromState === 'AddingItems' && toState === 'ArrangingPayment') {
            for (const line of data.order.lines) {
                if (!line.shippingLineId) {
                    return 'not all lines have shipping';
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
                const aggregateCtx = await requestContextService.forOrderMarket(storeCtx, aggregateOrder);
                // This part is responsible for automatically updating the state of the aggregate Order
                // based on the fulfillment state of all the associated seller Orders.
                const otherSellerOrders = (
                    await orderService.getSellerOrders(aggregateCtx, aggregateOrder)
                ).filter(so => !idsAreEqual(so.id, order.id));

                const sellerOrderStates = [...otherSellerOrders.map(so => so.state), toState];
                let targetState: OrderState | undefined;
                if (sellerOrderStates.every(state => state === 'Delivered')) {
                    targetState = 'Delivered';
                } else if (
                    sellerOrderStates.some(state => state === 'Delivered' || state === 'PartiallyDelivered')
                ) {
                    targetState = 'PartiallyDelivered';
                } else if (sellerOrderStates.every(state => state === 'Shipped' || state === 'Delivered')) {
                    targetState = 'Shipped';
                } else if (
                    sellerOrderStates.some(
                        state =>
                            state === 'PartiallyShipped' ||
                            state === 'Shipped' ||
                            state === 'PartiallyDelivered' ||
                            state === 'Delivered',
                    )
                ) {
                    targetState = 'PartiallyShipped';
                }
                if (targetState && targetState !== aggregateOrder.state) {
                    const result = await orderService.transitionToState(
                        aggregateCtx,
                        aggregateOrder.id,
                        targetState,
                    );
                    if (isGraphQlErrorResult(result)) {
                        // Log rather than throw: throwing here would roll back the Seller Order's
                        // own fulfillment/state transition if the aggregate Order is in a state
                        // without a valid path (e.g. Cancelled or Delivered).
                        Logger.error(
                            `Failed to transition aggregate Order ${String(aggregateOrder.id)} from "${aggregateOrder.state}" to "${targetState}": ${result.message}`,
                            'MultivendorOrderProcess',
                        );
                    }
                }
            }
        }
    },
};
