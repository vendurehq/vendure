import { OrderStateTransitionEvent } from '@vendure/core';

import { defineEmail } from '../../define-email';
import { orderEmailExtensionPoints } from '../../email-extension';
import { markPackageDefault } from '../../template/email-template';
import {
    findSampleOrder,
    isCustomerOrder,
    loadOrderForEmail,
    shippingLinesWithMethod,
    orderEmailContext,
} from '../order-helpers';

import { OrderConfirmationTemplate } from './template';

/** Order states in which the order confirmation has been (or should have been) sent. */
const CONFIRMED_STATES = new Set([
    'PaymentSettled',
    'PartiallyShipped',
    'Shipped',
    'PartiallyDelivered',
    'Delivered',
]);

/**
 * @description
 * Sent when an order's payment is settled.
 *
 * @docsCategory core plugins/Email
 * @docsPage Default emails
 * @since 4.0.0
 */
export const orderConfirmationEmail = defineEmail({
    type: 'order-confirmation',
    extensionPoints: orderEmailExtensionPoints,
    label: 'Order confirmation',
    event: OrderStateTransitionEvent,
    context: orderEmailContext<OrderStateTransitionEvent>(event => event.order.id),
    filter: event =>
        event.toState === 'PaymentSettled' &&
        event.fromState !== 'Modifying' &&
        !!event.order.customer &&
        isCustomerOrder(event.order),
    data: async ({ event, ctx, injector }) => {
        const order = await loadOrderForEmail(ctx, injector, event.order.id);
        return { order, shippingLines: shippingLinesWithMethod(order) };
    },
    recipient: ({ data }) => data.order.customer?.emailAddress ?? '',
    metadata: ({ data }) => ({ orderId: data.order.id }),
    template: markPackageDefault(OrderConfirmationTemplate),
    sample: async ({ ctx, injector, args }) => {
        const order = await findSampleOrder(ctx, injector, args);
        return order && new OrderStateTransitionEvent('ArrangingPayment', 'PaymentSettled', ctx, order);
    },
    orderSend: {
        targets: ({ order }) =>
            !isCustomerOrder(order)
                ? []
                : [
                      {
                          id: String(order.id),
                          label: `Order ${order.code}`,
                          eligible: CONFIRMED_STATES.has(order.state),
                          reason: CONFIRMED_STATES.has(order.state)
                              ? undefined
                              : `The order is "${order.state}". The confirmation is sent once payment is settled.`,
                      },
                  ],
        createEvent: ({ ctx, order }) =>
            new OrderStateTransitionEvent('ArrangingPayment', 'PaymentSettled', ctx, order),
    },
});
