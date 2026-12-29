import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    defaultOrderProcess,
    LanguageCode,
    mergeConfig,
    Order,
    OrderService,
    OrderState,
    Payment,
    PaymentMethodHandler,
    PaymentService,
    Refund,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import type { OverpaymentRefunder as OverpaymentRefunderType } from '@vendure/core/dist/service/helpers/overpayment-refunder/overpayment-refunder';
import { createTestEnvironment } from '@vendure/testing';
import { createRequire } from 'node:module';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    addManualPaymentDocument,
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createPromotionDocument,
    modifyOrderDocument,
    refundOrderDocument,
    settlePaymentDocument,
    settleRefundDocument,
} from './graphql/shared-definitions';
import {
    addPaymentDocument,
    adjustItemQuantityDocument,
    applyCouponCodeDocument,
    getActiveOrderDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { startGuestOrder } from './utils/test-order-utils';

// The internal class is not exported. With an import, Vite would load a second copy of it, which the
// app does not know.
const { OverpaymentRefunder } = createRequire(__filename)(
    '@vendure/core/dist/service/helpers/overpayment-refunder/overpayment-refunder',
);

const getOverpaidOrderDocument = graphql(`
    query GetOverpaidOrder($id: ID!) {
        order(id: $id) {
            id
            state
            totalWithTax
            payments {
                id
                amount
                state
                refunds {
                    total
                    state
                    reason
                }
            }
            history(options: { take: 100, filter: { type: { eq: "ORDER_NOTE" } } }) {
                items {
                    isPublic
                    data
                }
            }
        }
    }
`);

const getOrderLinesDocument = graphql(`
    query GetOverpaidOrderLines($id: ID!) {
        order(id: $id) {
            id
            lines {
                id
            }
        }
    }
`);

const createPayment = vi.fn();
const createRefund = vi.fn();
const cancelPayment = vi.fn();

/** Pays `metadata.amount`, or all that is left. `metadata.refund` says what a refund does. */
const testMethod = new PaymentMethodHandler({
    code: 'overpayment-test-method',
    description: [{ languageCode: LanguageCode.en, value: 'Test' }],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => {
        createPayment(amount);
        return {
            amount: metadata.amount ?? amount,
            state: metadata.authorize ? 'Authorized' : 'Settled',
            metadata,
        };
    },
    settlePayment: (ctx, order, payment) => ({ success: true, metadata: payment.metadata.onSettle }),
    cancelPayment: (ctx, order, payment) => {
        cancelPayment(payment.amount);
        return payment.metadata.cancel === 'fail'
            ? { success: false, state: 'Authorized', errorMessage: 'Too late' }
            : { success: true };
    },
    createRefund: async (ctx, input, amount, order, payment) => {
        await createRefund(amount);
        // Gives a second run the time to start
        await new Promise(resolve => setTimeout(resolve, 50));
        if (payment.metadata.refund === 'throw') {
            throw new Error('Connection lost');
        }
        const states = { fail: 'Failed', later: 'Pending' } as const;
        return { state: states[payment.metadata.refund as keyof typeof states] ?? 'Settled' };
    },
});

const noRefundMethod = new PaymentMethodHandler({
    code: 'no-refund-test-method',
    description: [{ languageCode: LanguageCode.en, value: 'No refund' }],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => ({
        amount: metadata.amount ?? amount,
        state: metadata.authorize ? 'Authorized' : 'Settled',
    }),
    settlePayment: () => ({ success: true }),
});

describe('Order paid with more than its total', () => {
    let placeOnlyWhenSettled = false;
    /** What the order process returns for the move to PaymentSettled. `false` refuses it without a message. */
    let completionResult: string | false | undefined;
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: {
                process: [
                    defaultOrderProcess,
                    {
                        onTransitionStart: (_fromState: OrderState, toState: OrderState) =>
                            toState === 'PaymentSettled' ? completionResult : undefined,
                    },
                ],
                orderPlacedStrategy: {
                    shouldSetAsPlaced: (_ctx: RequestContext, fromState: OrderState, toState: OrderState) =>
                        toState === 'PaymentSettled' ||
                        (toState === 'PaymentAuthorized' &&
                            fromState === 'ArrangingPayment' &&
                            !placeOnlyWhenSettled),
                },
            },
            paymentOptions: { paymentMethodHandlers: [testMethod, noRefundMethod] },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [testMethod, noRefundMethod].map(({ code }) => ({
                    name: code,
                    handler: { code, arguments: [] },
                })),
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        placeOnlyWhenSettled = false;
        completionResult = undefined;
        vi.clearAllMocks();
    });

    async function pay(metadata: Record<string, unknown> = {}, method = testMethod.code) {
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method, metadata },
        });
        return addPaymentToOrder;
    }

    /** Goes back to the cart, changes the quantity of the only line and returns to the payment. */
    async function changeQuantity(quantity: number): Promise<number> {
        await shopClient.query(transitionToStateDocument, { state: 'AddingItems' });
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        await shopClient.query(adjustItemQuantityDocument, {
            orderLineId: activeOrder?.lines[0].id as string,
            quantity,
        });
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        expect(transitionOrderToState).toMatchObject({ state: 'ArrangingPayment' });
        return getTotal();
    }

    async function getTotal(): Promise<number> {
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        return activeOrder?.totalWithTax as number;
    }

    async function getOrder(id: string) {
        await awaitRunningJobs(adminClient);
        const { order } = await adminClient.query(getOverpaidOrderDocument, { id });
        if (!order) {
            throw new Error(`Order ${id} not found`);
        }
        // Each order which is completed without a payment gets this note
        order.history.items = order.history.items.filter(
            item => !/no payment was made|was not recorded/.test(item.data.note),
        );
        // Postgres returns the rows in any order
        order.payments?.forEach(p => p.refunds.sort((a, b) => b.total - a.total));
        order.payments?.sort((a, b) => +a.id.replace('T_', '') - +b.id.replace('T_', ''));
        return order;
    }

    function refund(total: number, state = 'Settled') {
        return { total, state, reason: 'Overpayment' };
    }

    const money = (amount: number) => (amount / 100).toFixed(2);

    it('completes the order without a payment and refunds the excess', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid });
        const total = await changeQuantity(1);
        createPayment.mockClear();

        expect(await pay()).toMatchObject({ __typename: 'Order', state: 'PaymentSettled' });

        expect(createPayment).not.toHaveBeenCalled();
        const { order: withNote } = await adminClient.query(getOverpaidOrderDocument, { id });
        expect(
            withNote?.history.items.filter(item => !item.isPublic).map(item => item.data.note),
        ).toContainEqual(expect.stringContaining(`no payment was made with "${testMethod.code}"`));
        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([
            expect.objectContaining({ amount: paid, refunds: [refund(paid - total)] }),
        ]);
        expect(createRefund.mock.calls).toEqual([[paid - total]]);
        expect(order.history.items).toEqual([]);
    });

    it('refunds the newest payment first, and then the one before', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const first = (await getTotal()) - 500;
        await pay({ amount: first });
        await pay({ amount: 400 });
        const total = await changeQuantity(1);

        await pay();

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.map(p => p.refunds)).toEqual([[refund(first - total)], [refund(400)]]);
    });

    it('completes an order that is paid exactly, without a payment or a refund', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        const total = await getTotal();
        await changeQuantity(2);
        await pay({ amount: total });
        await changeQuantity(1);
        createPayment.mockClear();

        expect(await pay()).toMatchObject({ state: 'PaymentSettled' });

        expect(createPayment).not.toHaveBeenCalled();
        const order = await getOrder(id);
        expect(order.payments).toEqual([expect.objectContaining({ amount: total, refunds: [] })]);
        expect(createRefund).not.toHaveBeenCalled();
    });

    it('ignores the payment method when nothing is left to pay', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        await pay({ amount: (await getTotal()) - 100 });
        await changeQuantity(1);

        expect(await pay({}, 'does-not-exist')).toMatchObject({ state: 'PaymentSettled' });

        await awaitRunningJobs(adminClient);
        // Also no note about a payment method which does not exist
        const { order } = await adminClient.query(getOverpaidOrderDocument, { id });
        expect(order?.history.items).toEqual([]);
    });

    it('still pays an order with a total of 0 and no payments', async () => {
        await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'FREE',
                conditions: [],
                actions: [
                    { code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '100' }] },
                    { code: 'free_shipping', arguments: [] },
                ],
                translations: [{ languageCode: LanguageCode.en, name: 'Free' }],
            },
        });
        await startGuestOrder(shopClient, 'T_1', 1);
        await shopClient.query(transitionToStateDocument, { state: 'AddingItems' });
        await shopClient.query(applyCouponCodeDocument, { couponCode: 'FREE' });
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        expect(await getTotal()).toBe(0);

        expect(await pay()).toMatchObject({ state: 'PaymentSettled', payments: [{ amount: 0 }] });

        expect(createPayment.mock.calls).toEqual([[0]]);

        const manualId = await startGuestOrder(shopClient, 'T_1', 1);
        await shopClient.query(transitionToStateDocument, { state: 'AddingItems' });
        await shopClient.query(applyCouponCodeDocument, { couponCode: 'FREE' });
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentDocument, {
            input: { orderId: manualId, method: 'bank-transfer', metadata: {} },
        });
        expect(addManualPaymentToOrder).toMatchObject({ state: 'PaymentSettled', totalWithTax: 0 });
        expect((await getOrder(manualId)).payments).toEqual([expect.objectContaining({ amount: 0 })]);
    });

    it.each([
        ['Not allowed yet', 'Not allowed yet'],
        [false as const, 'Cannot transition Order from "ArrangingPayment" to "PaymentSettled"'],
    ])('returns an error when the process refuses with %s', async (result, transitionError) => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        await pay({ amount: (await getTotal()) - 100 });
        await changeQuantity(1);
        completionResult = result;

        expect(await pay()).toMatchObject({ errorCode: 'ORDER_STATE_TRANSITION_ERROR', transitionError });

        const { order } = await adminClient.query(getOverpaidOrderDocument, { id });
        expect(order?.state).toBe('ArrangingPayment');
        expect(order?.history.items).toEqual([]);
    });

    it('refunds the excess of an authorized payment after the capture', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid, authorize: true });
        const total = await changeQuantity(1);

        expect(await pay()).toMatchObject({ state: 'PaymentAuthorized' });
        const authorized = await getOrder(id);
        expect(authorized.payments).toEqual([expect.objectContaining({ state: 'Authorized', refunds: [] })]);

        await adminClient.query(settlePaymentDocument, { id: authorized.payments?.[0].id as string });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([
            expect.objectContaining({ amount: paid, state: 'Settled', refunds: [refund(paid - total)] }),
        ]);
    });

    it('keeps the excess of an authorized payment when staff raise the total before the capture', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid, authorize: true });
        const total = await changeQuantity(1);
        await pay();
        const { payments } = await getOrder(id);
        await adminClient.query(adminTransitionToStateDocument, { id, state: 'Modifying' });
        await adminClient.query(modifyOrderDocument, {
            input: {
                dryRun: false,
                orderId: id,
                surcharges: [
                    { description: 'Express service', price: 100, priceIncludesTax: true, taxRate: 0 },
                ],
            },
        });
        for (const state of ['ArrangingAdditionalPayment', 'PaymentAuthorized']) {
            const result = await adminClient.query(adminTransitionToStateDocument, { id, state });
            expect(result.transitionOrderToState).toMatchObject({ state });
            await awaitRunningJobs(adminClient);
        }

        await adminClient.query(settlePaymentDocument, { id: payments?.[0].id as string });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.totalWithTax).toBe(total + 100);
        expect(order.payments?.map(p => p.refunds)).toEqual([[refund(paid - total - 100)]]);
    });

    it('refunds the excess when the storefront moves the order to PaymentSettled', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid });
        const total = await changeQuantity(1);

        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'PaymentSettled',
        });

        expect(transitionOrderToState).toMatchObject({ state: 'PaymentSettled' });
        const order = await getOrder(id);
        expect(order.payments).toEqual([expect.objectContaining({ refunds: [refund(paid - total)] })]);
    });

    it('refunds the excess of a payment that is captured before the customer completes the order', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid, authorize: true });
        const total = await changeQuantity(1);
        const { payments } = await getOrder(id);

        await adminClient.query(settlePaymentDocument, { id: payments?.[0].id as string });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([
            expect.objectContaining({ state: 'Settled', refunds: [refund(paid - total)] }),
        ]);
    });

    it('keeps what a handler takes above the amount that core asked for', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        expect(await pay({ amount: (await getTotal()) + 100, authorize: true })).toMatchObject({
            state: 'PaymentAuthorized',
        });
        const { payments } = await getOrder(id);

        await adminClient.query(settlePaymentDocument, { id: payments?.[0].id as string });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([expect.objectContaining({ state: 'Settled', refunds: [] })]);
    });

    it('records no excess at the capture, also when the order is not placed until then', async () => {
        placeOnlyWhenSettled = true;
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        await pay({ amount: (await getTotal()) + 100, authorize: true });
        const { payments } = await getOrder(id);
        const paymentId = payments?.[0].id as string;
        // As a payment that was authorized before core saved what the handler took above the amount
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Payment)
            .save({ id: +paymentId.replace('T_', ''), metadata: {} });

        await adminClient.query(settlePaymentDocument, { id: paymentId });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([expect.objectContaining({ state: 'Settled', refunds: [] })]);
    });

    it('leaves the difference to staff when they change an order that is not placed yet', async () => {
        placeOnlyWhenSettled = true;
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        const paid = await getTotal();
        expect(await pay({ authorize: true })).toMatchObject({ state: 'PaymentAuthorized' });
        const { payments } = await getOrder(id);
        const paymentId = payments?.[0].id as string;
        await adminClient.query(adminTransitionToStateDocument, { id, state: 'Modifying' });
        const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
            input: {
                dryRun: false,
                orderId: id,
                surcharges: [{ description: 'Discount', price: -100, priceIncludesTax: true, taxRate: 0 }],
                refund: { paymentId, amount: 40, reason: 'Discount' },
            },
        });
        expect(modifyOrder).toMatchObject({ totalWithTax: paid - 100 });
        const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
            id,
            state: 'PaymentAuthorized',
        });
        expect(transitionOrderToState).toMatchObject({ state: 'PaymentAuthorized' });

        await adminClient.query(settlePaymentDocument, { id: paymentId });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.[0].refunds).toEqual([{ total: 40, state: 'Settled', reason: 'Discount' }]);
    });

    it('cancels an authorized payment when the settled payments cover the total', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 500;
        await pay({ amount: paid });
        await pay({ amount: 400, authorize: true });
        const total = await changeQuantity(1);

        expect(await pay()).toMatchObject({ state: 'PaymentSettled' });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([
            expect.objectContaining({ state: 'Settled', refunds: [refund(paid - total)] }),
            expect.objectContaining({ state: 'Cancelled', refunds: [] }),
        ]);
        expect(cancelPayment.mock.calls).toEqual([[400]]);
    });

    it('refunds the next payment when the refund of the newest one fails', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const first = (await getTotal()) - 500;
        await pay({ amount: first });
        await pay({ amount: 400, refund: 'fail' });
        const total = await changeQuantity(1);

        await pay();

        const order = await getOrder(id);
        expect(order.payments?.map(p => p.refunds)).toEqual([
            [refund(first + 400 - total)],
            [refund(400, 'Failed')],
        ]);
        expect(order.history.items).toEqual([]);
    });

    it('refunds the next payment when the provider reports later that a refund failed', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const first = (await getTotal()) - 500;
        await pay({ amount: first });
        await pay({ amount: 400, refund: 'later' });
        const total = await changeQuantity(1);
        await pay();
        const pending = await getOrder(id);
        expect(pending.payments?.map(p => p.refunds)).toEqual([
            [refund(first - total)],
            [refund(400, 'Pending')],
        ]);

        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const orderService = server.app.get(OrderService);
        const payments = await orderService.getOrderPayments(ctx, +id.replace('T_', ''));
        const refundId = payments.flatMap(p => p.refunds).find(r => r.state === 'Pending')?.id as number;
        await orderService.transitionRefundToState(ctx, refundId, 'Failed');

        const order = await getOrder(id);
        expect(order.payments?.map(p => p.refunds)).toEqual([
            [refund(first - total), refund(400)],
            [refund(400, 'Failed')],
        ]);
        expect(order.history.items).toEqual([]);
    });

    it('leaves a pending refund and a private note when no payment can be refunded', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid }, noRefundMethod.code);
        const total = await changeQuantity(1);

        await pay();

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.map(p => p.refunds)).toEqual([[refund(paid - total, 'Pending')]]);
        expect(order.history.items).toEqual([
            { isPublic: false, data: { note: expect.stringContaining(money(paid - total)) } },
        ]);
    });

    it('leaves a pending refund and a note when every refund fails', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 100;
        await pay({ amount: paid, refund: 'fail' });
        const total = await changeQuantity(1);

        await pay();

        const order = await getOrder(id);
        expect(order.payments?.[0].refunds.map(r => r.state).sort()).toEqual(['Failed', 'Pending']);
        expect(order.history.items).toHaveLength(1);
        expect(order.history.items[0].data.note).toContain(money(paid - total));
        expect(createRefund).toHaveBeenCalledTimes(1);
    });

    it('does not try another payment when it is unknown whether the refund was made', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        await pay({ amount: (await getTotal()) - 5000 });
        await pay({ amount: 4900, refund: 'throw' });
        const total = await changeQuantity(2);
        const { payments } = await getOrder(id);
        const excess = (payments ?? []).reduce((sum, p) => sum + p.amount, 0) - total;
        expect(excess).toBeGreaterThan(4900);

        await pay();

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.map(p => p.refunds)).toEqual([
            [refund(excess - 4900)],
            [refund(4900, 'Pending')],
        ]);
        expect(order.history.items).toHaveLength(1);
        expect(order.history.items[0].data.note).toContain('Connection lost');
    });

    it('does not refund the items that staff cancel later', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 500;
        await pay({ amount: paid });
        await pay({ amount: 400, authorize: true });
        const total = await changeQuantity(2);
        await pay();
        const { payments } = await getOrder(id);
        expect(payments?.map(p => p.refunds)).toEqual([[refund(paid - total)], []]);

        const { order: placed } = await adminClient.query(getOrderLinesDocument, { id });
        await adminClient.query(cancelOrderDocument, {
            input: {
                orderId: id,
                lines: [{ orderLineId: placed?.lines[0].id as string, quantity: 1 }],
            },
        });
        for (const state of ['Modifying', 'PaymentSettled']) {
            await adminClient.query(adminTransitionToStateDocument, { id, state });
        }

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.totalWithTax).toBeLessThan(total);
        expect(order.payments).toEqual(payments);
    });

    it('ignores an excess in the metadata of the customer', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        const total = await getTotal();

        // More than the total, as with a handler which rounds up. Core records no excess here.
        await pay({ amount: total + 100, vendureOverpaidAmount: 100 });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([expect.objectContaining({ refunds: [] })]);
    });

    it('ignores an excess in the metadata of a capture', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        await pay({
            amount: (await getTotal()) + 100,
            authorize: true,
            onSettle: { vendureOverpaidAmount: 100 },
        });
        const { payments } = await getOrder(id);

        await adminClient.query(settlePaymentDocument, { id: payments?.[0].id as string });

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments).toEqual([expect.objectContaining({ state: 'Settled', refunds: [] })]);
    });

    it('adds a note when an authorized payment cannot be cancelled', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        const paid = (await getTotal()) - 500;
        await pay({ amount: paid });
        await pay({ amount: 400, authorize: true, cancel: 'fail' });
        const total = await changeQuantity(1);

        await pay();

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.map(p => p.state)).toEqual(['Settled', 'Authorized']);
        expect(order.payments?.[0].refunds).toEqual([refund(paid - total)]);
        expect(order.history.items.map(item => item.data.note)).toEqual([
            expect.stringContaining('Too late'),
        ]);
    });

    it('adds a note when the handler has no function to cancel an authorized payment', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 3);
        await pay({ amount: (await getTotal()) - 500 });
        await pay({ amount: 400, authorize: true }, noRefundMethod.code);
        await changeQuantity(1);

        await pay();

        const order = await getOrder(id);
        expect(order.payments?.map(p => p.state)).toEqual(['Settled', 'Authorized']);
        expect(order.history.items.map(item => item.data.note)).toEqual([
            expect.stringContaining(`The authorized payment "${noRefundMethod.code}" is not needed`),
        ]);
    });

    it('refuses a payment for a placed order that is already paid', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        await pay();
        await adminClient.query(adminTransitionToStateDocument, { id, state: 'ArrangingAdditionalPayment' });
        createPayment.mockClear();
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });

        const result = await server.app.get(TransactionalConnection).withTransaction(ctx, txCtx =>
            server.app.get(OrderService).addPaymentToOrder(txCtx, +id.replace('T_', ''), {
                method: testMethod.code,
                metadata: {},
            }),
        );

        expect(result).toMatchObject({ __typename: 'OrderPaymentStateError' });
        expect(createPayment).not.toHaveBeenCalled();
        expect((await getOrder(id)).state).toBe('ArrangingAdditionalPayment');
    });

    describe('adding a manual payment', () => {
        async function addManualPayment(orderId: string) {
            const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentDocument, {
                input: { orderId, method: 'bank-transfer', transactionId: 'TX-1', metadata: {} },
            });
            return addManualPaymentToOrder;
        }

        it('completes a covered order without a payment and refunds the excess', async () => {
            const id = await startGuestOrder(shopClient, 'T_1', 3);
            const paid = (await getTotal()) - 100;
            await pay({ amount: paid });
            const total = await changeQuantity(1);

            expect(await addManualPayment(id)).toMatchObject({
                state: 'PaymentSettled',
                payments: [{ state: 'Settled' }],
            });

            const { order: withNote } = await adminClient.query(getOverpaidOrderDocument, { id });
            expect(
                withNote?.history.items.filter(item => !item.isPublic).map(item => item.data.note),
            ).toContainEqual(
                expect.stringContaining('A manual payment with "bank-transfer" (TX-1) was not recorded'),
            );
            const order = await getOrder(id);
            expect(order.payments).toEqual([
                expect.objectContaining({ amount: paid, refunds: [refund(paid - total)] }),
            ]);
        });

        it('completes an order that is paid exactly, without a payment or a refund', async () => {
            const id = await startGuestOrder(shopClient, 'T_1', 1);
            const total = await getTotal();
            await changeQuantity(2);
            await pay({ amount: total });
            await changeQuantity(1);

            expect(await addManualPayment(id)).toMatchObject({ state: 'PaymentSettled' });

            const order = await getOrder(id);
            expect(order.payments).toEqual([expect.objectContaining({ amount: total, refunds: [] })]);
        });

        it('waits for the capture of an authorized payment, and then refunds the excess', async () => {
            const id = await startGuestOrder(shopClient, 'T_1', 3);
            const paid = (await getTotal()) - 100;
            await pay({ amount: paid, authorize: true });
            const total = await changeQuantity(1);

            expect(await addManualPayment(id)).toMatchObject({ state: 'PaymentAuthorized' });

            const { payments } = await getOrder(id);
            expect(payments).toEqual([expect.objectContaining({ amount: paid, refunds: [] })]);
            await adminClient.query(settlePaymentDocument, { id: payments?.[0].id as string });
            const order = await getOrder(id);
            expect(order.state).toBe('PaymentSettled');
            expect(order.payments?.map(p => p.refunds)).toEqual([[refund(paid - total)]]);
        });

        it('adds a payment for what is left when the order is not covered', async () => {
            const id = await startGuestOrder(shopClient, 'T_1', 1);
            const total = await getTotal();
            await pay({ amount: 100 });

            expect(await addManualPayment(id)).toMatchObject({ state: 'PaymentSettled' });

            const order = await getOrder(id);
            expect(order.payments?.map(p => p.amount)).toEqual([100, total - 100]);
            expect(order.payments?.flatMap(p => p.refunds)).toEqual([]);
        });

        it.each([
            ['Not allowed yet', 'Not allowed yet'],
            [false as const, 'Cannot transition Order from "ArrangingPayment" to "PaymentSettled"'],
        ])('changes nothing when the process refuses with %s', async (result, message) => {
            const id = await startGuestOrder(shopClient, 'T_1', 3);
            const paid = (await getTotal()) - 100;
            await pay({ amount: paid });
            await changeQuantity(1);
            completionResult = result;

            await expect(addManualPayment(id)).rejects.toThrow(message);

            const { order } = await adminClient.query(getOverpaidOrderDocument, { id });
            expect(order?.state).toBe('ArrangingPayment');
            expect(order?.payments).toEqual([expect.objectContaining({ amount: paid, refunds: [] })]);
            expect(order?.history.items).toEqual([]);
        });

        describe('to an order in ArrangingAdditionalPayment', () => {
            async function addSurcharge(id: string, price: number) {
                await transition(id, 'Modifying');
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId: id,
                        surcharges: [
                            { description: 'Express service', price, priceIncludesTax: true, taxRate: 0 },
                        ],
                    },
                });
                expect(modifyOrder).toMatchObject({ id });
                await transition(id, 'ArrangingAdditionalPayment');
            }

            async function transition(id: string, state: string) {
                const result = await adminClient.query(adminTransitionToStateDocument, { id, state });
                expect(result.transitionOrderToState).toMatchObject({ state });
            }

            async function expectNoPayment(id: string) {
                const before = await getOrder(id);
                await transition(id, 'ArrangingAdditionalPayment');

                expect(await addManualPayment(id)).toMatchObject({ state: 'ArrangingAdditionalPayment' });

                const { order } = await adminClient.query(getOverpaidOrderDocument, { id });
                expect(order?.history.items.filter(item => !item.isPublic).map(i => i.data.note)).toEqual([
                    expect.stringContaining('A manual payment with "bank-transfer" (TX-1) was not recorded'),
                ]);
                // Staff can finish the order
                await transition(id, 'PaymentSettled');
                expect(await getOrder(id)).toEqual(before);
            }

            it('adds no payment when nothing is owed', async () => {
                const id = await startGuestOrder(shopClient, 'T_1', 1);
                await pay();

                await expectNoPayment(id);
            });

            it('adds no payment when money is owed to the customer, who can still be refunded', async () => {
                const id = await startGuestOrder(shopClient, 'T_1', 2);
                await pay();
                const { order: placed } = await adminClient.query(getOrderLinesDocument, { id });
                await adminClient.query(cancelOrderDocument, {
                    input: {
                        orderId: id,
                        lines: [{ orderLineId: placed?.lines[0].id as string, quantity: 1 }],
                    },
                });

                await expectNoPayment(id);

                const { payments, totalWithTax } = await getOrder(id);
                const amount = (payments?.[0].amount ?? 0) - totalWithTax;
                expect(amount).toBeGreaterThan(0);
                await adminClient.query(refundOrderDocument, {
                    input: { paymentId: payments?.[0].id as string, amount, reason: 'Cancelled' },
                });
                await transition(id, 'ArrangingAdditionalPayment');
                await transition(id, 'PaymentSettled');
                const order = await getOrder(id);
                expect(order.payments?.map(p => p.refunds)).toEqual([
                    [{ total: amount, state: 'Settled', reason: 'Cancelled' }],
                ]);
            });

            it('asks to settle the pending refund of the overpayment first', async () => {
                const id = await startGuestOrder(shopClient, 'T_1', 3);
                const paid = (await getTotal()) - 100;
                await pay({ amount: paid, refund: 'later' });
                const excess = paid - (await changeQuantity(1));
                await pay();
                expect((await getOrder(id)).payments?.[0].refunds).toEqual([refund(excess, 'Pending')]);
                await addSurcharge(id, excess + 500);

                await expect(addManualPayment(id)).rejects.toThrow('has a pending refund, settle it first');

                expect((await getOrder(id)).payments).toHaveLength(1);
                const pending = await server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(Refund)
                    .findOneByOrFail({ payment: { order: { id: +id.replace('T_', '') } } });
                await adminClient.query(settleRefundDocument, {
                    input: { id: `T_${pending.id}`, transactionId: 'by-hand' },
                });
                await addManualPayment(id);
                expect((await getOrder(id)).payments?.map(p => p.amount)).toEqual([paid, excess + 500]);
            });

            it('asks to refund the overpayment first when its refund did not start', async () => {
                const id = await startGuestOrder(shopClient, 'T_1', 3);
                const paid = (await getTotal()) - 100;
                await pay({ amount: paid });
                const excess = paid - (await changeQuantity(1));
                const run = vi
                    .spyOn(server.app.get<OverpaymentRefunderType>(OverpaymentRefunder), 'refundOverpayment')
                    .mockResolvedValue(undefined);
                await pay();
                const { payments } = await getOrder(id);
                run.mockRestore();
                await addSurcharge(id, excess + 500);

                await expect(addManualPayment(id)).rejects.toThrow('has a pending refund, settle it first');

                await adminClient.query(refundOrderDocument, {
                    input: { paymentId: payments?.[0].id as string, amount: excess, reason: 'By hand' },
                });
                await addManualPayment(id);
                await transition(id, 'PaymentSettled');
                const order = await getOrder(id);
                expect(order.payments?.map(p => p.amount)).toEqual([paid, excess + 500]);
                expect(order.payments?.[0].refunds.map(r => r.total)).toEqual([excess]);
            });

            it('keeps the internal error when the difference is not an overpayment', async () => {
                const id = await startGuestOrder(shopClient, 'T_1', 1);
                await pay();
                await addSurcharge(id, 500);
                const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
                // The customer pays a part of the modification
                await server.app.get(TransactionalConnection).withTransaction(ctx, txCtx =>
                    server.app.get(OrderService).addPaymentToOrder(txCtx, +id.replace('T_', ''), {
                        method: testMethod.code,
                        metadata: { amount: 200 },
                    }),
                );

                await expect(addManualPayment(id)).rejects.toThrow('should equal the unsettled');
            });
        });
    });

    describe('running the refund again', () => {
        let id: string;

        beforeEach(async () => {
            id = await startGuestOrder(shopClient, 'T_1', 3);
            await pay({ amount: (await getTotal()) - 100 });
        });

        const getRefunder = () => server.app.get<OverpaymentRefunderType>(OverpaymentRefunder);
        const refundOverpayment = () => getRefunder().refundOverpayment(+id.replace('T_', ''));

        async function getRecord() {
            const [payment] = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Payment)
                .findBy({ order: { id: +id.replace('T_', '') } });
            return payment.metadata.vendureOverpaidAmount;
        }

        it('refunds once when the job runs twice', async () => {
            const total = await changeQuantity(1);
            await pay();
            const { payments } = await getOrder(id);

            await refundOverpayment();

            const order = await getOrder(id);
            expect(order.payments).toEqual(payments);
            expect(order.payments?.[0].refunds).toEqual([refund((payments?.[0].amount ?? 0) - total)]);
            expect(createRefund).toHaveBeenCalledTimes(1);
        });

        it('keeps the pending refund and its note when a run stops before the provider answered', async () => {
            await changeQuantity(1);
            const send = vi.spyOn(getRefunder() as any, 'sendRefund').mockRejectedValue(new Error('Stopped'));
            await pay();
            await getOrder(id);
            send.mockRestore();

            await refundOverpayment();

            const order = await getOrder(id);
            expect(order.payments?.[0].refunds.map(r => r.state)).toEqual(['Pending']);
            expect(createRefund).not.toHaveBeenCalled();
            expect(order.history.items).toHaveLength(1);
            expect(order.history.items[0].data.note).toContain('its result is not known');
        });

        it('refunds another payment when the refund fails after a second run', async () => {
            await pay({ amount: 60, refund: 'fail' });
            const total = await changeQuantity(1);
            const { payments } = await getOrder(id);
            const refunder = getRefunder() as any;
            const sendRefund = refunder.sendRefund.bind(refunder);
            // The second run starts while the refund of the first one is still pending
            const send = vi
                .spyOn(refunder, 'sendRefund')
                .mockImplementationOnce(async (...args: unknown[]) => {
                    await refundOverpayment();
                    return sendRefund(...args);
                });
            await pay();

            const order = await getOrder(id);
            send.mockRestore();
            expect(order.payments?.map(p => p.refunds)).toEqual([
                // By the second run, and by the first one after the failure
                [refund((payments?.[0].amount ?? 0) - total), refund(60)],
                [refund(60, 'Failed')],
            ]);
            expect(order.history.items).toEqual([]);
        });

        it('waits until staff have finished a modification', async () => {
            await pay({ amount: 60, authorize: true });
            const total = await changeQuantity(1);
            const run = vi.spyOn(getRefunder(), 'refundOverpayment').mockResolvedValue(undefined);
            await pay();
            const { payments: paid } = await getOrder(id);
            await adminClient.query(adminTransitionToStateDocument, { id, state: 'Modifying' });
            run.mockRestore();

            await refundOverpayment();

            const modifying = await getOrder(id);
            expect(modifying.state).toBe('Modifying');
            expect(modifying.payments).toEqual(paid);
            await adminClient.query(adminTransitionToStateDocument, { id, state: 'PaymentSettled' });
            const order = await getOrder(id);
            expect(order.payments?.map(p => [p.state, p.refunds])).toEqual([
                ['Settled', [refund((paid?.[0].amount ?? 0) - total)]],
                ['Cancelled', []],
            ]);
        });

        it('asks staff to refund when the payment method was removed before the refund was sent', async () => {
            const total = await changeQuantity(1);
            const paymentService = server.app.get(PaymentService);
            const find = vi
                .spyOn(paymentService as any, 'createRefundViaPaymentMethodHandler')
                .mockResolvedValue(false);
            await pay();

            const order = await getOrder(id);
            find.mockRestore();
            const amount = (order.payments?.[0].amount ?? 0) - total;
            expect(order.payments?.[0].refunds).toEqual([refund(amount, 'Pending')]);
            expect(order.history.items.map(item => item.data.note)).toEqual([
                expect.stringContaining(`The customer paid ${money(amount)}`),
            ]);
        });

        it('does not count a refund of staff with the same reason', async () => {
            await changeQuantity(1);
            const run = vi.spyOn(getRefunder(), 'refundOverpayment').mockResolvedValue(undefined);
            await pay({}, testMethod.code);
            const { payments, totalWithTax } = await getOrder(id);
            run.mockRestore();
            const paymentId = payments?.[0].id as string;
            const input = { paymentId, amount: 1000, reason: 'Overpayment' };
            await adminClient.query(refundOrderDocument, { input });

            await refundOverpayment();

            const order = await getOrder(id);
            const refunded = order.payments?.[0].refunds.reduce((sum, r) => sum + r.total, 0);
            expect(refunded).toBe((payments?.[0].amount ?? 0) - totalWithTax);
        });

        // SQLite has one connection, so two transactions cannot run at once
        const hasParallelTransactions = !!process.env.DB && process.env.DB !== 'sqljs';
        it.runIf(hasParallelTransactions)('refunds once when two jobs run at once', async () => {
            await changeQuantity(1);
            await pay();
            // Together with the job of the payment
            await Promise.all([refundOverpayment(), refundOverpayment()]);

            const order = await getOrder(id);
            expect(order.payments?.[0].refunds).toHaveLength(1);
            expect(createRefund).toHaveBeenCalledTimes(1);
        });

        it.runIf(hasParallelTransactions)('makes staff wait while the provider is asked', async () => {
            await pay({ amount: 60, refund: 'fail' });
            await changeQuantity(1);
            const settledByStaff = new Promise<unknown>(resolve => {
                createRefund.mockImplementationOnce(async () => {
                    const pending = await server.app
                        .get(TransactionalConnection)
                        .rawConnection.getRepository(Refund)
                        .findOneOrFail({ where: { state: 'Pending', total: 60 }, order: { id: 'DESC' } });
                    const input = { id: `T_${pending.id}`, transactionId: 'by-hand' };
                    adminClient
                        .query(settleRefundDocument, { input })
                        .then(resolve, () => resolve('refused'));
                    await new Promise(done => setTimeout(done, 500));
                });
            });

            await pay();

            // The provider refused the refund first, and another payment was refunded instead
            expect(await settledByStaff).toBe('refused');
            const order = await getOrder(id);
            expect(order.payments?.[1].refunds).toEqual([refund(60, 'Failed')]);
        });

        it('adds a note when the job cannot be added', async () => {
            await changeQuantity(1);
            const add = vi
                .spyOn((getRefunder() as any).jobQueue, 'add')
                .mockRejectedValueOnce(new Error('No connection'));
            await pay();

            await vi.waitFor(async () => {
                const order = await getOrder(id);
                expect(order.history.items.map(item => item.data.note)).toEqual([
                    expect.stringContaining('the refund could not be started'),
                ]);
                expect(order.payments?.[0].refunds).toEqual([]);
            });
            add.mockRestore();
        });

        it('adds no job for an excess that is already refunded', async () => {
            await changeQuantity(1);
            await pay();
            await getOrder(id);
            const add = vi.spyOn((getRefunder() as any).jobQueue, 'add');

            for (const state of ['Modifying', 'PaymentSettled']) {
                await adminClient.query(adminTransitionToStateDocument, { id, state });
            }

            const order = await getOrder(id);
            expect(order.state).toBe('PaymentSettled');
            expect(add).not.toHaveBeenCalled();
            expect(order.history.items).toEqual([]);
            add.mockRestore();
        });

        it('closes the excess when staff refunded more than that', async () => {
            const total = await changeQuantity(1);
            const run = vi.spyOn(getRefunder(), 'refundOverpayment').mockResolvedValue(undefined);
            await pay();
            const { payments } = await getOrder(id);
            run.mockRestore();
            const { id: paymentId, amount: paid } = payments?.[0] as { id: string; amount: number };
            await adminClient.query(refundOrderDocument, {
                input: { paymentId, amount: paid - total + 100, reason: 'By hand' },
            });

            await refundOverpayment();

            expect(await getRecord()).toBe(0);
        });

        it('keeps the excess open while a payment is not captured', async () => {
            id = await startGuestOrder(shopClient, 'T_1', 3);
            await pay({ amount: (await getTotal()) - 100, authorize: true });
            await changeQuantity(1);
            await pay();
            const record = await getRecord();
            expect(record).toBeGreaterThan(0);
            // A custom process can leave PaymentAuthorized before the capture
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order)
                .update(+id.replace('T_', ''), { state: 'PartiallyShipped' });

            await refundOverpayment();

            expect(await getRecord()).toBe(record);
        });

        it('tries again without a note when the order cannot be read to cancel a payment', async () => {
            await pay({ amount: 60, authorize: true });
            await changeQuantity(1);
            const run = vi.spyOn(getRefunder(), 'refundOverpayment').mockResolvedValue(undefined);
            await pay();
            await getOrder(id);
            run.mockRestore();
            const read = vi
                .spyOn(getRefunder() as any, 'getLockedOrder')
                .mockRejectedValueOnce(new Error('Lock timeout'));

            await expect(refundOverpayment()).rejects.toThrow('Lock timeout');
            read.mockRestore();
            await refundOverpayment();

            const order = await getOrder(id);
            expect(order.payments?.map(p => p.state)).toEqual(['Settled', 'Cancelled']);
            expect(order.history.items).toEqual([]);
        });

        it('refunds only what a refund by hand left', async () => {
            const total = await changeQuantity(1);
            const run = vi.spyOn(getRefunder(), 'refundOverpayment').mockResolvedValue(undefined);
            await pay();
            const { payments } = await getOrder(id);
            expect(run).toHaveBeenCalledTimes(1);
            run.mockRestore();
            const payment = payments?.[0];
            const byHand = 1000;
            await adminClient.query(refundOrderDocument, {
                input: { paymentId: payment?.id as string, amount: byHand, reason: 'By hand' },
            });

            await refundOverpayment();

            const order = await getOrder(id);
            expect(order.payments?.[0].refunds.map(r => r.total).sort((a, b) => a - b)).toEqual(
                [byHand, (payment?.amount ?? 0) - total - byHand].sort((a, b) => a - b),
            );
        });
    });
});
