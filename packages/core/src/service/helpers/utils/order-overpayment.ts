import { omit } from '@vendure/common/lib/omit';
import { summate } from '@vendure/common/lib/shared-utils';

import type { PaymentMetadata } from '../../../common/types/common-types';
import type { Order } from '../../../entity/order/order.entity';
import type { Payment } from '../../../entity/payment/payment.entity';
import type { Refund } from '../../../entity/refund/refund.entity';
import type { OrderState } from '../order-state-machine/order-state';

import { totalCoveredByPayments } from './order-utils';

/**
 * The key in the private metadata of a Payment which holds the excess of its Order: what the
 * Payments covered above the total when the Order was completed. An authorized Payment can be
 * captured days later, and by then the Order can be overpaid for other reasons, such as cancelled
 * items, which staff refund. Only the recorded amount is refunded automatically. When that is
 * done, the record is lowered to what was refunded.
 */
export const OVERPAID_AMOUNT_KEY = 'vendureOverpaidAmount';

/**
 * The key in the private metadata of a Payment which holds what its PaymentMethodHandler took above
 * the amount that core asked for. Core cannot know if that is a surcharge or an outdated amount, so
 * it is not refunded automatically.
 */
const EXTRA_AMOUNT_KEY = 'vendureExtraAmount';

export const OVERPAYMENT_REFUND_REASON = 'Overpayment';

/**
 * The metadata of the Refunds of the recorded excess. The reason cannot tell them apart, because
 * staff can use the same text for another refund.
 */
export const OVERPAYMENT_REFUND_METADATA = { vendureOverpaymentRefund: true };

export function isOverpaymentRefund(refund: Refund): boolean {
    return refund.metadata?.vendureOverpaymentRefund === true;
}

/** The excess which was recorded when the Order was completed, or 0. */
export function getRecordedOverpayment(order: Order): number {
    const recorded = (order.payments ?? []).map(p => p.metadata?.[OVERPAID_AMOUNT_KEY]);
    return Math.max(0, ...recorded.filter(amount => Number.isFinite(amount)));
}

/**
 * Removes the amounts of core from metadata. A PaymentMethodHandler can copy the metadata which the
 * customer sent, and only core may set the amount that is refunded automatically.
 */
export function withoutCoreAmounts<T extends PaymentMetadata | undefined>(metadata: T): T {
    return metadata ? (omit(metadata, [OVERPAID_AMOUNT_KEY, EXTRA_AMOUNT_KEY]) as T) : metadata;
}

/** The metadata of a new Payment, with what the handler took above the requested amount. */
export function toPaymentMetadata(
    metadata: PaymentMetadata | undefined,
    requestedAmount: number,
    amount: number,
): PaymentMetadata | undefined {
    const result = withoutCoreAmounts(metadata);
    return requestedAmount < amount ? { ...result, [EXTRA_AMOUNT_KEY]: amount - requestedAmount } : result;
}

/**
 * Whether the Payments of the Order already cover its total, so that it is completed without another
 * one. An Order with a total of 0 and nothing paid still gets a Payment of 0, which completes it.
 */
export function isCoveredByEarlierPayments(order: Order): boolean {
    const covered = totalCoveredByPayments(order);
    return 0 < covered && order.totalWithTax <= covered;
}

/**
 * Whether the Order, which just moved from the given state, is completed for the first time. A custom
 * process can do that from another state than `ArrangingPayment`, before the Order is placed.
 * `PaymentAuthorized`, `Modifying` and `ArrangingAdditionalPayment` follow an earlier completion, so
 * staff refund any difference there. Only the last state is known: an Order which is not placed yet
 * and comes from a custom state counts as a first completion, also if it was authorized before.
 */
export function isFirstCompletion(order: Order, fromState: OrderState): boolean {
    // An OrderProcess can refuse the move without an error, and the Order then keeps its state
    const isPaidNow =
        order.state !== fromState &&
        (order.state === 'PaymentSettled' || order.state === 'PaymentAuthorized');
    const isAfterCompletion =
        fromState === 'PaymentAuthorized' ||
        fromState === 'Modifying' ||
        fromState === 'ArrangingAdditionalPayment';
    return isPaidNow && (fromState === 'ArrangingPayment' || (!order.orderPlacedAt && !isAfterCompletion));
}

/**
 * Records the excess in the Payments of an Order which is completed now, and returns the Payments
 * that changed. A record of an earlier checkout is replaced. Its settled Refunds are added to the new
 * one, because `getOverpaymentToRefund()` subtracts all Refunds of an excess from the record.
 */
export function recordOverpayment(order: Order): Payment[] {
    const extra = order.payments
        .filter(isActivePayment)
        .reduce((sum, p) => sum + Number(p.metadata?.[EXTRA_AMOUNT_KEY] ?? 0), 0);
    const excess = totalCoveredByPayments(order) - order.totalWithTax - extra;
    const settledRefunds = order.payments
        .flatMap(getNonFailedRefunds)
        .filter(refund => refund.state === 'Settled' && isOverpaymentRefund(refund));
    const record = excess + summate(settledRefunds, 'total');
    const holder = 0 < excess ? order.payments.find(isActivePayment) : undefined;
    const changed = order.payments.filter(
        p => p.metadata?.[OVERPAID_AMOUNT_KEY] !== (p === holder ? record : undefined),
    );
    for (const payment of changed) {
        payment.metadata = omit(payment.metadata ?? {}, [OVERPAID_AMOUNT_KEY]);
        if (payment === holder) {
            payment.metadata[OVERPAID_AMOUNT_KEY] = record;
        }
    }
    return changed;
}

/** The amount of the Payment without its Refunds. A pending Refund counts, a failed one does not. */
export function getRefundableAmount(payment: Payment): number {
    return payment.amount - summate(getNonFailedRefunds(payment), 'total');
}

/** What the Settled Payments hold above the total of the Order. Negative if they do not cover it. */
export function getSettledExcess(order: Order): number {
    const settled = order.payments.filter(p => p.state === 'Settled');
    return settled.reduce((sum, p) => sum + getRefundableAmount(p), 0) - order.totalWithTax;
}

/**
 * How much of the recorded excess is still to be refunded. Refunds which staff made in the meantime
 * lower the settled excess, so they are not paid again.
 */
export function getOverpaymentToRefund(order: Order): number {
    return Math.min(getRecordedOverpayment(order) - getRefundedOverpayment(order), getSettledExcess(order));
}

/** The total of the Refunds of the excess, with the pending ones. */
export function getRefundedOverpayment(order: Order): number {
    const refunds = (order.payments ?? []).flatMap(getNonFailedRefunds).filter(isOverpaymentRefund);
    return summate(refunds, 'total');
}

/**
 * What is still to be returned to the customer: the Refunds which are not settled yet, and the part
 * of the recorded excess which has no Refund yet. A Refund by staff counts for the excess too: the record
 * is lowered only when the job runs, and the job waits while staff change the Order.
 */
export function getUnfinishedRefundTotal(order: Order): number {
    const refunds = order.payments.flatMap(getNonFailedRefunds);
    const pendingRefunds = refunds.filter(refund => refund.state !== 'Settled');
    const withoutRefund = Math.max(0, getRecordedOverpayment(order) - summate(refunds, 'total'));
    return summate(pendingRefunds, 'total') + withoutRefund;
}

export function hasFailedOverpaymentRefund(payment: Payment): boolean {
    return !!payment.refunds?.some(r => r.state === 'Failed' && isOverpaymentRefund(r));
}

function isActivePayment(payment: Payment): boolean {
    return payment.state === 'Settled' || payment.state === 'Authorized';
}

/** Whether the Payment can still be captured. A custom PaymentProcess can add more states before the capture. */
export function isUncapturedPayment(payment: Payment): boolean {
    return !['Settled', 'Cancelled', 'Declined', 'Error'].includes(payment.state);
}

function getNonFailedRefunds(payment: Payment) {
    return payment.refunds?.filter(refund => refund.state !== 'Failed') ?? [];
}
