/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    defaultFulfillmentProcess,
    defaultOrderProcess,
    defaultPaymentProcess,
    defaultRefundProcess,
    EventBus,
    type FulfillmentProcess,
    FulfillmentStateTransitionEvent,
    LanguageCode,
    manualFulfillmentHandler,
    mergeConfig,
    type OrderProcess,
    OrderService,
    OrderStateTransitionEvent,
    PaymentMethodHandler,
    type PaymentProcess,
    type PaymentState,
    PaymentStateTransitionEvent,
    Refund,
    type RefundState,
    RefundStateTransitionEvent,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, type ErrorResultGuard } from '@vendure/testing';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    type fulfillmentFragment,
    type orderFragment,
    type paymentFragment,
    type refundFragment,
} from './graphql/fragments-admin';
import { type FragmentOf } from './graphql/graphql-admin';
import {
    addManualPaymentDocument,
    adminTransitionToStateDocument,
    createFulfillmentDocument,
    getCustomerListDocument,
    getOrderDocument,
    getOrderFulfillmentsDocument,
    refundOrderDocument,
    settlePaymentDocument,
    settleRefundDocument,
    transitFulfillmentDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, addPaymentDocument } from './graphql/shop-definitions';
import { proceedToArrangingPayment } from './utils/test-order-utils';

type Veto = { from: string; to: string; mode: 'boolean' | 'async' } | undefined;

let veto: Veto;
let refundResultState: RefundState = 'Pending';
const paymentTransitionEndSpy = vi.fn();
const refundTransitionEndSpy = vi.fn();
const paymentEventSpy = vi.fn();
const refundEventSpy = vi.fn();
const orderTransitionEndSpy = vi.fn();
const fulfillmentTransitionEndSpy = vi.fn();
const orderEventSpy = vi.fn();
const fulfillmentEventSpy = vi.fn();

function vetoResult(fromState: string, toState: string): false | Promise<false> | undefined {
    if (veto && veto.from === fromState && veto.to === toState) {
        return veto.mode === 'async' ? Promise.resolve(false) : false;
    }
}

const vetoPaymentProcess: PaymentProcess<PaymentState> = {
    onTransitionStart: (fromState, toState) => vetoResult(fromState, toState),
    onTransitionEnd: (fromState, toState) => paymentTransitionEndSpy(fromState, toState),
};

const vetoRefundProcess: typeof defaultRefundProcess = {
    onTransitionStart: (fromState, toState) => vetoResult(fromState, toState),
    onTransitionEnd: (fromState, toState) => refundTransitionEndSpy(fromState, toState),
};

const vetoOrderProcess: OrderProcess<'ArrangingPayment'> = {
    transitions: {
        ArrangingPayment: { to: ['ArrangingPayment'], mergeStrategy: 'merge' },
    },
    onTransitionStart: (fromState, toState) => vetoResult(fromState, toState),
    onTransitionEnd: (fromState, toState) => orderTransitionEndSpy(fromState, toState),
};

const vetoFulfillmentProcess: FulfillmentProcess<'Pending'> = {
    transitions: {
        Pending: { to: ['Pending'], mergeStrategy: 'merge' },
    },
    onTransitionStart: (fromState, toState) => vetoResult(fromState, toState),
    onTransitionEnd: (fromState, toState) => fulfillmentTransitionEndSpy(fromState, toState),
};

const testPaymentHandler = new PaymentMethodHandler({
    code: 'veto-test-handler',
    description: [{ languageCode: LanguageCode.en, value: 'Veto test handler' }],
    args: {},
    createPayment: (ctx, order, amount) => ({ state: 'Authorized', amount }),
    settlePayment: () => ({ success: true }),
    createRefund: () => ({ state: refundResultState, transactionId: 'refund-1' }),
});

describe('Transitions cancelled by onTransitionStart', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: {
                process: [defaultOrderProcess, vetoOrderProcess],
            },
            shippingOptions: {
                process: [defaultFulfillmentProcess, vetoFulfillmentProcess],
            },
            paymentOptions: {
                paymentMethodHandlers: [testPaymentHandler],
                process: [defaultPaymentProcess, vetoPaymentProcess],
                refundProcess: [defaultRefundProcess, vetoRefundProcess],
            },
        }),
    );

    const paymentGuard: ErrorResultGuard<FragmentOf<typeof paymentFragment>> = createErrorResultGuard(
        input => !!input.id,
    );
    const refundGuard: ErrorResultGuard<FragmentOf<typeof refundFragment>> = createErrorResultGuard(
        input => !!input.id,
    );
    const orderGuard: ErrorResultGuard<FragmentOf<typeof orderFragment>> = createErrorResultGuard(
        input => !!input.id,
    );
    const fulfillmentGuard: ErrorResultGuard<FragmentOf<typeof fulfillmentFragment>> = createErrorResultGuard(
        input => !!input.id,
    );

    let customerEmails: string[];

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testPaymentHandler.code,
                        handler: { code: testPaymentHandler.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 5,
        });
        await adminClient.asSuperAdmin();
        const { customers } = await adminClient.query(getCustomerListDocument, {});
        customerEmails = customers.items.map(c => c.emailAddress);

        const eventBus = server.app.get(EventBus);
        eventBus.registerBlockingEventHandler({
            id: 'veto-test-payment-event',
            event: PaymentStateTransitionEvent,
            handler: event => paymentEventSpy(event.fromState, event.toState),
        });
        eventBus.registerBlockingEventHandler({
            id: 'veto-test-order-event',
            event: OrderStateTransitionEvent,
            handler: event => orderEventSpy(event.fromState, event.toState),
        });
        eventBus.registerBlockingEventHandler({
            id: 'veto-test-fulfillment-event',
            event: FulfillmentStateTransitionEvent,
            handler: event => fulfillmentEventSpy(event.fromState, event.toState),
        });
        eventBus.registerBlockingEventHandler({
            id: 'veto-test-refund-event',
            event: RefundStateTransitionEvent,
            handler: event => refundEventSpy(event.fromState, event.toState),
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        veto = undefined;
        paymentTransitionEndSpy.mockClear();
        refundTransitionEndSpy.mockClear();
        paymentEventSpy.mockClear();
        refundEventSpy.mockClear();
        orderTransitionEndSpy.mockClear();
        fulfillmentTransitionEndSpy.mockClear();
        orderEventSpy.mockClear();
        fulfillmentEventSpy.mockClear();
    });

    async function createOrderInArrangingPayment(customerIndex: number) {
        await shopClient.asUserWithCredentials(customerEmails[customerIndex], 'test');
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        return (await proceedToArrangingPayment(shopClient)) as string;
    }

    async function getOrder(orderId: string) {
        const { order } = await adminClient.query(getOrderDocument, { id: orderId });
        return order!;
    }

    async function getPersistedRefundState(refundId: string) {
        const refund = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Refund)
            .findOneByOrFail({ id: refundId.replace('T_', '') });
        return refund.state;
    }

    for (const [customerIndex, mode] of [
        [0, 'boolean'],
        [1, 'async'],
    ] as const) {
        it(`keeps a new Payment in Created when Created -> Authorized is cancelled (${mode})`, async () => {
            const orderId = await createOrderInArrangingPayment(customerIndex);
            veto = { from: 'Created', to: 'Authorized', mode };

            await shopClient.query(addPaymentDocument, {
                input: { method: testPaymentHandler.code, metadata: {} },
            });

            const order = await getOrder(orderId);
            expect(order.payments?.map(p => p.state)).toEqual(['Created']);
            expect(order.state).toBe('ArrangingPayment');
            expect(paymentEventSpy).not.toHaveBeenCalled();
            expect(paymentTransitionEndSpy).not.toHaveBeenCalled();
        });
    }

    it('keeps a manual Payment in Created when Created -> Settled is cancelled', async () => {
        const orderId = await createOrderInArrangingPayment(3);
        veto = { from: 'Created', to: 'Settled', mode: 'boolean' };

        await adminClient.query(addManualPaymentDocument, {
            input: { orderId, method: 'manual', transactionId: 'manual-1', metadata: {} },
        });

        const order = await getOrder(orderId);
        expect(order.payments?.map(p => p.state)).toEqual(['Created']);
        expect(order.state).toBe('ArrangingPayment');
        expect(paymentEventSpy).not.toHaveBeenCalled();
        expect(paymentTransitionEndSpy).not.toHaveBeenCalled();
    });

    describe('Order transition', () => {
        let orderId: string;

        beforeAll(async () => {
            orderId = await createOrderInArrangingPayment(4);
        });

        it('keeps the Order in ArrangingPayment when ArrangingPayment -> AddingItems is cancelled (async)', async () => {
            veto = { from: 'ArrangingPayment', to: 'AddingItems', mode: 'async' };

            const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'AddingItems',
            });

            const result = transitionOrderToState as FragmentOf<typeof orderFragment>;
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('ArrangingPayment');
            expect((await getOrder(orderId)).state).toBe('ArrangingPayment');
            expect(orderEventSpy).not.toHaveBeenCalled();
            expect(orderTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('keeps the Order unchanged when the ArrangingPayment -> ArrangingPayment self-transition is cancelled', async () => {
            veto = { from: 'ArrangingPayment', to: 'ArrangingPayment', mode: 'boolean' };

            const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'ArrangingPayment',
            });

            const result = transitionOrderToState as FragmentOf<typeof orderFragment>;
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('ArrangingPayment');
            expect(orderEventSpy).not.toHaveBeenCalled();
            expect(orderTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('runs an allowed ArrangingPayment -> ArrangingPayment self-transition', async () => {
            const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'ArrangingPayment',
            });

            const result = transitionOrderToState as FragmentOf<typeof orderFragment>;
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('ArrangingPayment');
            expect(orderEventSpy).toHaveBeenCalledWith('ArrangingPayment', 'ArrangingPayment');
            expect(orderTransitionEndSpy).toHaveBeenCalledWith('ArrangingPayment', 'ArrangingPayment');
        });

        it('transitions the Order when the transition is allowed', async () => {
            const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'AddingItems',
            });

            const result = transitionOrderToState as FragmentOf<typeof orderFragment>;
            orderGuard.assertSuccess(result);
            expect(result.state).toBe('AddingItems');
            expect((await getOrder(orderId)).state).toBe('AddingItems');
            expect(orderEventSpy).toHaveBeenCalledWith('ArrangingPayment', 'AddingItems');
            expect(orderTransitionEndSpy).toHaveBeenCalledWith('ArrangingPayment', 'AddingItems');
        });
    });

    describe('Payment and Refund of one Order', () => {
        let orderId: string;
        let paymentId: string;
        let refundId: string;

        beforeAll(async () => {
            orderId = await createOrderInArrangingPayment(2);
        });

        it('authorizes a new Payment when the transition is allowed', async () => {
            await shopClient.query(addPaymentDocument, {
                input: { method: testPaymentHandler.code, metadata: {} },
            });

            const order = await getOrder(orderId);
            paymentId = order.payments![0].id;
            expect(order.payments?.map(p => p.state)).toEqual(['Authorized']);
            expect(order.state).toBe('PaymentAuthorized');
            expect(paymentEventSpy).toHaveBeenCalledWith('Created', 'Authorized');
            expect(paymentTransitionEndSpy).toHaveBeenCalledWith('Created', 'Authorized');
        });

        it('keeps the Payment in Authorized when Authorized -> Settled is cancelled', async () => {
            veto = { from: 'Authorized', to: 'Settled', mode: 'boolean' };

            const { settlePayment } = await adminClient.query(settlePaymentDocument, { id: paymentId });

            paymentGuard.assertErrorResult(settlePayment);
            const order = await getOrder(orderId);
            expect(order.payments?.map(p => p.state)).toEqual(['Authorized']);
            expect(order.state).toBe('PaymentAuthorized');
            expect(paymentEventSpy).not.toHaveBeenCalled();
            expect(paymentTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('settles the Payment when the transition is allowed', async () => {
            const { settlePayment } = await adminClient.query(settlePaymentDocument, { id: paymentId });

            paymentGuard.assertSuccess(settlePayment);
            expect(settlePayment.state).toBe('Settled');
            expect((await getOrder(orderId)).state).toBe('PaymentSettled');
            expect(paymentEventSpy).toHaveBeenCalledWith('Authorized', 'Settled');
            expect(paymentTransitionEndSpy).toHaveBeenCalledWith('Authorized', 'Settled');
        });

        it('keeps a new Refund in Pending when Pending -> Settled is cancelled', async () => {
            veto = { from: 'Pending', to: 'Settled', mode: 'boolean' };
            refundResultState = 'Settled';

            const { refundOrder } = await adminClient.query(refundOrderDocument, {
                input: { paymentId, amount: 100 },
            });

            refundGuard.assertSuccess(refundOrder);
            refundId = refundOrder.id;
            expect(refundOrder.state).toBe('Pending');
            expect(await getPersistedRefundState(refundId)).toBe('Pending');
            expect(refundEventSpy).not.toHaveBeenCalled();
            expect(refundTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('keeps the Refund in Pending when settleRefund is cancelled (async)', async () => {
            veto = { from: 'Pending', to: 'Settled', mode: 'async' };

            const { settleRefund } = await adminClient.query(settleRefundDocument, {
                input: { id: refundId, transactionId: 'settle-1' },
            });

            refundGuard.assertSuccess(settleRefund);
            expect(settleRefund.state).toBe('Pending');
            expect(await getPersistedRefundState(refundId)).toBe('Pending');
            expect(refundEventSpy).not.toHaveBeenCalled();
            expect(refundTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('keeps the Refund in Pending when transitionRefundToState is cancelled', async () => {
            veto = { from: 'Pending', to: 'Settled', mode: 'boolean' };
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });

            await server.app
                .get(OrderService)
                .transitionRefundToState(ctx, refundId.replace('T_', ''), 'Settled');

            expect(await getPersistedRefundState(refundId)).toBe('Pending');
            expect(refundEventSpy).not.toHaveBeenCalled();
            expect(refundTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('settles the Refund when the transition is allowed', async () => {
            const { settleRefund } = await adminClient.query(settleRefundDocument, {
                input: { id: refundId, transactionId: 'settle-2' },
            });

            refundGuard.assertSuccess(settleRefund);
            expect(settleRefund.state).toBe('Settled');
            expect(await getPersistedRefundState(refundId)).toBe('Settled');
            expect(refundEventSpy).toHaveBeenCalledWith('Pending', 'Settled');
            expect(refundTransitionEndSpy).toHaveBeenCalledWith('Pending', 'Settled');
        });

        async function getFulfillments() {
            const { order } = await adminClient.query(getOrderFulfillmentsDocument, { id: orderId });
            return order!;
        }

        let fulfillmentId: string;

        it('keeps a new Fulfillment in Created when Created -> Pending is cancelled', async () => {
            veto = { from: 'Created', to: 'Pending', mode: 'boolean' };
            const order = await getOrder(orderId);

            const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: order.lines.map(l => ({ orderLineId: l.id, quantity: l.quantity })),
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [{ name: 'method', value: 'Test' }],
                    },
                },
            });

            fulfillmentGuard.assertSuccess(addFulfillmentToOrder);
            fulfillmentId = addFulfillmentToOrder.id;
            expect(addFulfillmentToOrder.state).toBe('Created');
            expect((await getFulfillments()).fulfillments?.map(f => f.state)).toEqual(['Created']);
            expect(fulfillmentEventSpy).not.toHaveBeenCalled();
            expect(fulfillmentTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('moves the Fulfillment to Pending when the transition is allowed', async () => {
            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Pending',
            });

            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Pending');
            expect(fulfillmentEventSpy).toHaveBeenCalledWith('Created', 'Pending');
            expect(fulfillmentTransitionEndSpy).toHaveBeenCalledWith('Created', 'Pending');
        });

        it('keeps the Fulfillment unchanged when the Pending -> Pending self-transition is cancelled', async () => {
            veto = { from: 'Pending', to: 'Pending', mode: 'boolean' };

            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Pending',
            });

            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Pending');
            expect(fulfillmentEventSpy).not.toHaveBeenCalled();
            expect(fulfillmentTransitionEndSpy).not.toHaveBeenCalled();
        });

        it('runs an allowed Pending -> Pending self-transition', async () => {
            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Pending',
            });

            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Pending');
            expect(fulfillmentEventSpy).toHaveBeenCalledWith('Pending', 'Pending');
            expect(fulfillmentTransitionEndSpy).toHaveBeenCalledWith('Pending', 'Pending');
        });

        it('keeps the Fulfillment in Pending when Pending -> Shipped is cancelled (async)', async () => {
            veto = { from: 'Pending', to: 'Shipped', mode: 'async' };

            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Shipped',
            });

            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Pending');
            const { state, fulfillments } = await getFulfillments();
            expect(fulfillments?.map(f => f.state)).toEqual(['Pending']);
            expect(state).toBe('PaymentSettled');
            expect(fulfillmentEventSpy).not.toHaveBeenCalled();
            expect(fulfillmentTransitionEndSpy).not.toHaveBeenCalled();
            expect(orderEventSpy).not.toHaveBeenCalled();
        });

        it('ships the Fulfillment and the Order when the transition is allowed', async () => {
            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Shipped',
            });

            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Shipped');
            expect((await getFulfillments()).state).toBe('Shipped');
            expect(fulfillmentEventSpy).toHaveBeenCalledWith('Pending', 'Shipped');
            expect(orderEventSpy).toHaveBeenCalledWith('PaymentSettled', 'Shipped');
        });
    });
});
