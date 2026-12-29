import { describe, expect, it } from 'vitest';

import type { PaymentMetadata } from '../../../common/types/common-types';
import { Order } from '../../../entity/order/order.entity';
import { Payment } from '../../../entity/payment/payment.entity';
import { Refund } from '../../../entity/refund/refund.entity';
import type { OrderState } from '../order-state-machine/order-state';

import {
    getOverpaymentToRefund,
    getRecordedOverpayment,
    getRefundedOverpayment,
    getUnfinishedRefundTotal,
    isFirstCompletion,
    OVERPAYMENT_REFUND_METADATA,
    recordOverpayment,
    toPaymentMetadata,
    withoutCoreAmounts,
} from './order-overpayment';

function createOrder(total: number, payments: Array<Partial<Payment>>): Order {
    return new Order({
        totalWithTax: total,
        payments: payments.map(p => new Payment({ state: 'Settled', metadata: {}, refunds: [], ...p })),
    });
}

describe('metadata of core', () => {
    const forged = { vendureOverpaidAmount: 100, vendureExtraAmount: 50, reference: 'abc' };

    it('removes both amounts and keeps the rest', () => {
        expect(withoutCoreAmounts(forged)).toEqual({ reference: 'abc' });
        expect(withoutCoreAmounts(undefined)).toBeUndefined();
    });

    it('saves only what the handler really took above the requested amount', () => {
        expect(toPaymentMetadata(forged, 1000, 1000)).toEqual({ reference: 'abc' });
        expect(toPaymentMetadata(forged, 1000, 900)).toEqual({ reference: 'abc' });
        expect(toPaymentMetadata(forged, 1000, 1020)).toEqual({ reference: 'abc', vendureExtraAmount: 20 });
        expect(toPaymentMetadata(undefined, 1000, 1000)).toBeUndefined();
    });
});

describe('recordOverpayment()', () => {
    const overpaymentRefund: PaymentMetadata = OVERPAYMENT_REFUND_METADATA;

    it('records the excess of all payments in one of them', () => {
        const order = createOrder(1000, [{ amount: 900 }, { amount: 400, state: 'Authorized' }]);

        expect(recordOverpayment(order)).toEqual([order.payments[0]]);
        expect(order.payments.map(p => p.metadata)).toEqual([{ vendureOverpaidAmount: 300 }, {}]);
    });

    it('leaves out what a handler took above the requested amount', () => {
        const order = createOrder(1000, [{ amount: 1300, metadata: { vendureExtraAmount: 100 } }]);

        recordOverpayment(order);

        expect(getRecordedOverpayment(order)).toBe(200);
    });

    it('replaces an old record, and removes it when nothing is overpaid', () => {
        const order = createOrder(1000, [
            { amount: 500, state: 'Cancelled', metadata: { vendureOverpaidAmount: 700 } },
            { amount: 1200 },
        ]);

        expect(recordOverpayment(order)).toHaveLength(2);
        expect(order.payments.map(p => p.metadata)).toEqual([{}, { vendureOverpaidAmount: 200 }]);

        order.payments[1].amount = 1000;
        expect(recordOverpayment(order)).toEqual([order.payments[1]]);
        expect(getRecordedOverpayment(order)).toBe(0);
    });

    it('adds the settled refunds of an earlier excess, which are subtracted again later', () => {
        const refunds = [new Refund({ total: 500, state: 'Settled', metadata: overpaymentRefund })];
        const order = createOrder(800, [{ amount: 1500, refunds }]);

        recordOverpayment(order);

        expect(getOverpaymentToRefund(order)).toBe(200);
    });

    it('subtracts a pending refund of an earlier excess only once', () => {
        const refunds = [new Refund({ total: 500, state: 'Pending', metadata: overpaymentRefund })];
        const order = createOrder(800, [{ amount: 1500, refunds }]);

        recordOverpayment(order);

        expect(getOverpaymentToRefund(order)).toBe(200);
    });

    it('does not take a refund of staff with the same reason for one of the excess', () => {
        const order = createOrder(1000, [{ amount: 1300, metadata: { vendureExtraAmount: 100 } }]);
        recordOverpayment(order);

        order.payments[0].refunds = [
            new Refund({ total: 100, state: 'Settled', reason: 'Overpayment', metadata: {} }),
        ];

        expect(getOverpaymentToRefund(order)).toBe(200);
    });

    it('changes nothing without an active payment', () => {
        const order = createOrder(1000, [{ amount: 1200, state: 'Declined' }]);

        expect(recordOverpayment(order)).toEqual([]);
    });
});

describe('getUnfinishedRefundTotal()', () => {
    it.each<[string, Array<Partial<Refund>>, number]>([
        ['no refund', [], 500],
        ['a part refunded by staff', [{ total: 200, state: 'Settled' }], 300],
        ['all refunded by staff', [{ total: 500, state: 'Settled' }], 0],
        ['a pending refund', [{ total: 500, state: 'Pending', metadata: OVERPAYMENT_REFUND_METADATA }], 500],
        ['a failed refund', [{ total: 500, state: 'Failed', metadata: OVERPAYMENT_REFUND_METADATA }], 500],
    ])('of a recorded excess of 500 with %s', (_, refunds, expected) => {
        const order = createOrder(1000, [
            {
                amount: 1500,
                metadata: { vendureOverpaidAmount: 500 },
                refunds: refunds.map(input => new Refund(input)),
            },
        ]);

        expect(getUnfinishedRefundTotal(order)).toBe(expected);
    });
});

it('reads no amounts from an order without loaded payments', () => {
    const order = new Order({ totalWithTax: 1000 });

    expect(getRecordedOverpayment(order)).toBe(0);
    expect(getRefundedOverpayment(order)).toBe(0);
});

describe('isFirstCompletion()', () => {
    const custom = 'ValidatingPayment' as OrderState;

    it.each<[OrderState, OrderState, boolean, boolean]>([
        ['ArrangingPayment', 'PaymentSettled', false, true],
        ['ArrangingPayment', 'PaymentAuthorized', false, true],
        ['ArrangingPayment', 'PaymentSettled', true, true],
        ['ArrangingPayment', 'AddingItems', false, false],
        [custom, 'PaymentSettled', false, true],
        [custom, 'PaymentSettled', true, false],
        ['PaymentAuthorized', 'PaymentSettled', false, false],
        ['Modifying', 'PaymentAuthorized', false, false],
        ['ArrangingAdditionalPayment', 'PaymentSettled', false, false],
        // The process refused the move
        ['ArrangingPayment', 'ArrangingPayment', false, false],
        ['PaymentSettled', 'PaymentSettled', false, false],
    ])('from %s to %s, placed: %s', (fromState, state, isPlaced, expected) => {
        const order = new Order({ state, orderPlacedAt: isPlaced ? new Date() : undefined });

        expect(isFirstCompletion(order, fromState)).toBe(expected);
    });
});
