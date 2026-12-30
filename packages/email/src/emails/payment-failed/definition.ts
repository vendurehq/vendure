import { Order, PaymentStateTransitionEvent, RequestContext } from '@vendure/core';

import { defineEmail, OrderEmailTarget } from '../../define-email';
import { orderEmailExtensionPoints } from '../../email-extension';
import { markPackageDefault } from '../../template/email-template';
import {
    findSampleOrderWithTarget,
    formatOrderAmount,
    isCustomerOrder,
    loadOrderForEmail,
    orderEmailContext,
} from '../order-helpers';

import { PaymentFailedTemplate } from './template';

const FAILED_STATES = new Set(['Declined', 'Error']);
const SUCCESSFUL_STATES = new Set(['Authorized', 'Settled']);

function targets(order: Order): OrderEmailTarget[] {
    // The payment of a seller order moves the money of the customer on to the seller
    const payments = isCustomerOrder(order) ? (order.payments ?? []) : [];
    const paid = payments.some(p => SUCCESSFUL_STATES.has(p.state));
    return payments
        .filter(p => p.state !== 'Cancelled')
        .map(payment => {
            const failed = FAILED_STATES.has(payment.state);
            return {
                id: String(payment.id),
                label: `Payment #${String(payment.id)} of ${formatOrderAmount(payment.amount, order.currencyCode)} (${payment.method}): ${payment.state}`,
                eligible: failed && !paid,
                reason: ineligibleReason(payment.state, failed, paid),
            };
        });
}

function ineligibleReason(state: string, failed: boolean, paid: boolean): string | undefined {
    if (!failed) {
        return `The payment is "${state}", not Declined or Error.`;
    }
    if (paid) {
        return 'The order has a successful payment, so this failure no longer applies.';
    }
    return undefined;
}

function createEvent(ctx: RequestContext, order: Order, targetId: string) {
    const payment = (order.payments ?? []).find(p => String(p.id) === targetId);
    if (!payment) {
        throw new Error(`Order ${order.code} has no payment with id "${targetId}"`);
    }
    // A preview may use a payment that didn't fail; the email is about a failure either way.
    const toState = FAILED_STATES.has(payment.state) ? payment.state : 'Declined';
    return new PaymentStateTransitionEvent('Created', toState, ctx, payment, order);
}

/**
 * @description
 * Sent when a payment is declined or fails with an error.
 *
 * @docsCategory core plugins/Email
 * @docsPage Default emails
 * @since 4.0.0
 */
export const paymentFailedEmail = defineEmail({
    type: 'payment-failed',
    extensionPoints: orderEmailExtensionPoints,
    label: 'Payment failed',
    event: PaymentStateTransitionEvent,
    context: orderEmailContext<PaymentStateTransitionEvent>(event => event.order.id),
    filter: event =>
        FAILED_STATES.has(event.toState) && !!event.order.customer && isCustomerOrder(event.order),
    data: async ({ event, ctx, injector }) => {
        const order = await loadOrderForEmail(ctx, injector, event.order.id);
        const { payment } = event;
        return {
            order,
            payment: {
                amount: payment.amount,
                method: payment.method,
                errorMessage: payment.errorMessage ?? null,
            },
        };
    },
    recipient: ({ data }) => data.order.customer?.emailAddress ?? '',
    metadata: ({ data, event }) => ({ orderId: data.order.id, paymentId: event.payment.id }),
    template: markPackageDefault(PaymentFailedTemplate),
    sample: async ({ ctx, injector, args }) => {
        const found = await findSampleOrderWithTarget(ctx, injector, args, targets, qb =>
            qb.innerJoin('order.payments', 'payment', 'payment.state IN (:...failedStates)', {
                failedStates: [...FAILED_STATES],
            }),
        );
        return found && createEvent(ctx, found.order, found.targetId);
    },
    orderSend: {
        targets: ({ order }) => targets(order),
        createEvent: ({ ctx, order, targetId }) => createEvent(ctx, order, targetId),
    },
});
