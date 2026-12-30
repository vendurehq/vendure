import { OrderStateTransitionEvent } from '@vendure/core';

import { defineEmail } from '../../define-email';
import { orderEmailExtensionPoints } from '../../email-extension';
import { markPackageDefault } from '../../template/email-template';
import { findSampleOrder, isCustomerOrder, loadOrderForEmail, orderEmailContext } from '../order-helpers';

import { OrderCancelledTemplate } from './template';

/**
 * @description
 * Sent when an order is cancelled.
 *
 * @docsCategory core plugins/Email
 * @docsPage Default emails
 * @since 4.0.0
 */
export const orderCancelledEmail = defineEmail({
    type: 'order-cancelled',
    extensionPoints: orderEmailExtensionPoints,
    label: 'Order cancelled',
    event: OrderStateTransitionEvent,
    context: orderEmailContext<OrderStateTransitionEvent>(event => event.order.id),
    filter: event =>
        event.toState === 'Cancelled' &&
        !!event.order.customer &&
        !!event.order.orderPlacedAt &&
        isCustomerOrder(event.order),
    data: async ({ event, ctx, injector }) => ({
        order: await loadOrderForEmail(ctx, injector, event.order.id),
    }),
    recipient: ({ data }) => data.order.customer?.emailAddress ?? '',
    metadata: ({ data }) => ({ orderId: data.order.id }),
    template: markPackageDefault(OrderCancelledTemplate),
    sample: async ({ ctx, injector, args }) => {
        const order = await findSampleOrder(
            ctx,
            injector,
            args,
            args.order ? undefined : { states: ['Cancelled'] },
        );
        return order && new OrderStateTransitionEvent('PaymentSettled', 'Cancelled', ctx, order);
    },
    orderSend: {
        targets: ({ order }) =>
            !isCustomerOrder(order)
                ? []
                : [
                      {
                          id: String(order.id),
                          label: `Order ${order.code}`,
                          eligible: order.state === 'Cancelled',
                          reason:
                              order.state === 'Cancelled'
                                  ? undefined
                                  : `The order is "${order.state}", not cancelled.`,
                      },
                  ],
        createEvent: ({ ctx, order }) =>
            new OrderStateTransitionEvent('PaymentSettled', 'Cancelled', ctx, order),
    },
});
