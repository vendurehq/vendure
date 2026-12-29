import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    defaultOrderProcess,
    EventBus,
    manualFulfillmentHandler,
    mergeConfig,
    Order,
    OrderProcess,
    OrderService,
    OrderStateTransitionEvent,
    RequestContext,
    RequestContextService,
    VendureEvent,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
    partialPaymentMethod,
    testSuccessfulPaymentMethod,
    twoStagePaymentMethod,
} from './fixtures/test-payment-methods';
import { graphql } from './graphql/graphql-admin';
import {
    addManualPaymentDocument,
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createFulfillmentDocument,
    getOrderHistoryDocument,
    modifyOrderDocument,
    settlePaymentDocument,
    transitFulfillmentDocument,
} from './graphql/shared-definitions';
import {
    addPaymentDocument,
    adjustItemQuantityDocument,
    getActiveOrderDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';
import { startGuestOrder } from './utils/test-order-utils';

const getOrderToShipDocument = graphql(`
    query GetOrderToShip($id: ID!) {
        order(id: $id) {
            id
            state
            totalWithTax
            lines {
                id
                quantity
            }
            payments {
                id
                state
            }
        }
    }
`);

type FulfillmentTarget = 'Pending' | 'Shipped' | 'Delivered' | 'Cancelled';

let refusal: string | false | undefined;
let errorAtEnd: string | undefined;
let onPaid: ((ctx: RequestContext, order: Order) => Promise<void>) | undefined;
let onShipped: ((ctx: RequestContext, order: Order) => Promise<void>) | undefined;
const refusingProcess: OrderProcess<never> = {
    onTransitionStart(fromState, toState) {
        if (fromState === 'PaymentSettled' && toState === 'Shipped') {
            return refusal;
        }
    },
    async onTransitionEnd(fromState, toState, { ctx, order }) {
        if (toState === 'PaymentSettled') {
            await onPaid?.(ctx, order);
        }
        if (toState === 'Shipped') {
            await onShipped?.(ctx, order);
        }
        if (toState === 'Shipped' && errorAtEnd) {
            throw new Error(errorAtEnd);
        }
    },
};

class HookEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public name: string,
    ) {
        super();
    }
}

describe('Order which is shipped before it is paid', () => {
    const paymentMethodHandlers = [twoStagePaymentMethod, partialPaymentMethod, testSuccessfulPaymentMethod];
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: { process: [defaultOrderProcess, refusingProcess] },
            paymentOptions: { paymentMethodHandlers },
        }),
    );
    const transitions: Array<{ from: string; to: string; stateOfOrder: string }> = [];

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: paymentMethodHandlers.map(({ code }) => ({
                    name: code,
                    handler: { code, arguments: [] },
                })),
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        server.app
            .get(EventBus)
            .ofType(OrderStateTransitionEvent)
            .subscribe(({ fromState: from, toState: to, order }) =>
                transitions.push({ from, to, stateOfOrder: order.state }),
            );
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        refusal = undefined;
        errorAtEnd = undefined;
        onPaid = undefined;
        onShipped = undefined;
    });

    async function getOrder(id: string) {
        const { order } = await adminClient.query(getOrderToShipDocument, { id });
        if (!order) {
            throw new Error(`No order ${id}`);
        }
        return order;
    }

    async function pay(method: string, metadata: Record<string, unknown> = {}) {
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method, metadata },
        });
        if (!addPaymentToOrder || 'errorCode' in addPaymentToOrder) {
            throw new Error(JSON.stringify(addPaymentToOrder));
        }
    }

    async function placeOrder(quantity: number, method = twoStagePaymentMethod.code) {
        const id = await startGuestOrder(shopClient, 'T_1', quantity);
        await pay(method);
        return id;
    }

    /** Creates a Fulfillment of the first line, and moves it through the given states. */
    async function fulfill(orderId: string, quantity: number, ...states: FulfillmentTarget[]) {
        const { lines } = await getOrder(orderId);
        const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
            input: {
                lines: [{ orderLineId: lines[0].id, quantity }],
                handler: {
                    code: manualFulfillmentHandler.code,
                    arguments: [
                        { name: 'method', value: 'Test' },
                        { name: 'trackingCode', value: '' },
                    ],
                },
            },
        });
        if (!('id' in addFulfillmentToOrder)) {
            throw new Error(JSON.stringify(addFulfillmentToOrder));
        }
        for (const state of states.filter(s => s !== 'Pending')) {
            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: addFulfillmentToOrder.id,
                state,
            });
            expect(transitionFulfillmentToState).toMatchObject({ state });
        }
    }

    async function settle(orderId: string, index = 0) {
        const { payments } = await getOrder(orderId);
        const { settlePayment } = await adminClient.query(settlePaymentDocument, {
            id: payments?.[index].id ?? '',
        });
        expect(settlePayment).toMatchObject({ state: 'Settled' });
    }

    async function transition(id: string, state: string) {
        const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
            id,
            state,
        });
        return transitionOrderToState;
    }

    async function getHistoryTransitions(id: string) {
        const { order } = await adminClient.query(getOrderHistoryDocument, {
            id,
            options: { filter: { type: { eq: 'ORDER_STATE_TRANSITION' } }, sort: { id: 'ASC' } },
        });
        return order?.history.items.map(({ data }) => `${data.from}->${data.to}`);
    }

    /**
     * Staff can move the Order after a failed transition. The event of the move to Modifying arrives
     * last, so an event of the failed transition would be in the list before it.
     */
    async function expectOneMoveToShippedByHand(id: string) {
        expect(await transition(id, 'Shipped')).toMatchObject({ state: 'Shipped' });
        expect(await transition(id, 'Modifying')).toMatchObject({ state: 'Modifying' });
        await expect.poll(() => transitions.at(-1)?.to).toBe('Modifying');
        expect(transitions).toEqual([
            { from: 'PaymentAuthorized', to: 'PaymentSettled', stateOfOrder: 'PaymentSettled' },
            { from: 'PaymentSettled', to: 'Shipped', stateOfOrder: 'Shipped' },
            { from: 'Shipped', to: 'Modifying', stateOfOrder: 'Modifying' },
        ]);
    }

    it('stays in PaymentAuthorized until the payment, and then moves on to Shipped', async () => {
        const id = await placeOrder(2);
        await fulfill(id, 2, 'Shipped');
        expect((await getOrder(id)).state).toBe('PaymentAuthorized');

        transitions.length = 0;
        await settle(id);

        expect((await getOrder(id)).state).toBe('Shipped');
        // Subscribers receive the events after the commit
        await expect
            .poll(() => transitions)
            .toEqual([
                { from: 'PaymentAuthorized', to: 'PaymentSettled', stateOfOrder: 'PaymentSettled' },
                { from: 'PaymentSettled', to: 'Shipped', stateOfOrder: 'Shipped' },
            ]);
        expect((await getHistoryTransitions(id))?.slice(-2)).toEqual([
            'PaymentAuthorized->PaymentSettled',
            'PaymentSettled->Shipped',
        ]);
    });

    it.each<{ name: string; fulfillments: Array<[number, ...FulfillmentTarget[]]>; expected: string }>([
        { name: 'no fulfillment', fulfillments: [], expected: 'PaymentSettled' },
        { name: 'a pending one', fulfillments: [[2, 'Pending']], expected: 'PaymentSettled' },
        { name: 'a cancelled one', fulfillments: [[2, 'Shipped', 'Cancelled']], expected: 'PaymentSettled' },
        { name: 'a part shipped', fulfillments: [[1, 'Shipped']], expected: 'PartiallyShipped' },
        {
            name: 'a part shipped and the rest pending',
            fulfillments: [
                [1, 'Shipped'],
                [1, 'Pending'],
            ],
            expected: 'PartiallyShipped',
        },
        {
            name: 'a cancelled one that was shipped again',
            fulfillments: [
                [2, 'Shipped', 'Cancelled'],
                [2, 'Shipped'],
            ],
            expected: 'Shipped',
        },
        {
            name: 'a part delivered and the rest shipped',
            fulfillments: [
                [1, 'Shipped', 'Delivered'],
                [1, 'Shipped'],
            ],
            expected: 'PartiallyDelivered',
        },
        { name: 'all delivered', fulfillments: [[2, 'Shipped', 'Delivered']], expected: 'Delivered' },
    ])('$name: goes to $expected when it is paid', async ({ fulfillments, expected }) => {
        const id = await placeOrder(2);
        for (const [quantity, ...states] of fulfillments) {
            await fulfill(id, quantity, ...states);
        }
        await settle(id);
        expect((await getOrder(id)).state).toBe(expected);
    });

    it('does not count cancelled items', async () => {
        const id = await placeOrder(3);
        await fulfill(id, 2, 'Shipped');
        const { lines } = await getOrder(id);
        const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
            input: { orderId: id, lines: [{ orderLineId: lines[0].id, quantity: 1 }] },
        });
        expect(cancelOrder).not.toHaveProperty('errorCode');
        await settle(id);
        expect((await getOrder(id)).state).toBe('Shipped');
    });

    it('moves on when the last of several payments is settled', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 2);
        const { totalWithTax } = await getOrder(id);
        await pay(partialPaymentMethod.code, { amount: 100, authorizeOnly: true });
        await pay(partialPaymentMethod.code, { amount: totalWithTax - 100, authorizeOnly: true });
        await fulfill(id, 2, 'Shipped');

        await settle(id, 0);
        expect((await getOrder(id)).state).toBe('PaymentAuthorized');
        await settle(id, 1);
        expect((await getOrder(id)).state).toBe('Shipped');
    });

    it('completes a checkout with a manual payment of a shipped order', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 1);
        await fulfill(id, 1, 'Shipped');
        expect((await getOrder(id)).state).toBe('ArrangingPayment');

        const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentDocument, {
            input: { orderId: id, method: 'cash', transactionId: '1', metadata: {} },
        });
        expect(addManualPaymentToOrder).toMatchObject({ state: 'Shipped' });
    });

    it('completes a shipped order whose earlier payments cover the total', async () => {
        const id = await startGuestOrder(shopClient, 'T_1', 2);
        const { totalWithTax } = await getOrder(id);
        await pay(partialPaymentMethod.code, { amount: totalWithTax - 1 });
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'AddingItems',
        });
        expect(transitionOrderToState).toMatchObject({ state: 'AddingItems' });
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        await shopClient.query(adjustItemQuantityDocument, {
            orderLineId: activeOrder?.lines[0].id ?? '',
            quantity: 1,
        });
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        await fulfill(id, 1, 'Shipped');

        await pay(partialPaymentMethod.code, { amount: 0 });
        expect((await getOrder(id)).state).toBe('Shipped');
    });

    it('goes back to Shipped from Modifying', async () => {
        const id = await placeOrder(1, testSuccessfulPaymentMethod.code);
        await fulfill(id, 1, 'Shipped');
        expect((await getOrder(id)).state).toBe('Shipped');

        expect(await transition(id, 'Modifying')).toMatchObject({ state: 'Modifying' });
        expect(await transition(id, 'PaymentSettled')).toMatchObject({ state: 'Shipped' });
    });

    it('stays in PaymentAuthorized when it comes back from Modifying', async () => {
        const id = await placeOrder(1);
        await fulfill(id, 1, 'Shipped');
        await transition(id, 'Modifying');
        expect(await transition(id, 'PaymentAuthorized')).toMatchObject({ state: 'PaymentAuthorized' });
    });

    it('goes to PartiallyShipped after an additional payment for an added item', async () => {
        const id = await placeOrder(1, testSuccessfulPaymentMethod.code);
        await fulfill(id, 1, 'Shipped');
        await transition(id, 'Modifying');
        const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
            input: { dryRun: false, orderId: id, addItems: [{ productVariantId: 'T_2', quantity: 1 }] },
        });
        expect(modifyOrder).not.toHaveProperty('errorCode');
        expect(await transition(id, 'ArrangingAdditionalPayment')).toMatchObject({
            state: 'ArrangingAdditionalPayment',
        });
        const { addManualPaymentToOrder } = await adminClient.query(addManualPaymentDocument, {
            input: { orderId: id, method: 'cash', transactionId: '1', metadata: {} },
        });
        expect(addManualPaymentToOrder).toMatchObject({ state: 'ArrangingAdditionalPayment' });

        expect(await transition(id, 'PaymentSettled')).toMatchObject({ state: 'PartiallyShipped' });
    });

    it.each([
        { name: 'a message', value: 'Not yet' },
        { name: 'false', value: false as const },
    ])('keeps the payment when an OrderProcess refuses Shipped with $name', async ({ value }) => {
        const id = await placeOrder(1);
        await fulfill(id, 1, 'Shipped');
        refusal = value;
        transitions.length = 0;
        await settle(id);

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.[0].state).toBe('Settled');
        expect((await getHistoryTransitions(id))?.at(-1)).toBe('PaymentAuthorized->PaymentSettled');

        // A refusal of a transition by hand publishes no event either
        await transition(id, 'Shipped');
        expect((await getOrder(id)).state).toBe('PaymentSettled');

        refusal = undefined;
        await expectOneMoveToShippedByHand(id);
    });

    it('keeps the payment when an OrderProcess throws at the end of the transition to Shipped', async () => {
        const id = await placeOrder(1);
        await fulfill(id, 1, 'Shipped');
        errorAtEnd = 'The ERP is down';
        transitions.length = 0;
        await settle(id);

        const order = await getOrder(id);
        expect(order.state).toBe('PaymentSettled');
        expect(order.payments?.[0].state).toBe('Settled');
        expect((await getHistoryTransitions(id))?.at(-1)).toBe('PaymentAuthorized->PaymentSettled');

        errorAtEnd = undefined;
        await expectOneMoveToShippedByHand(id);
    });

    it('moves to Shipped once when an OrderProcess ships the order as soon as it is paid', async () => {
        const id = await placeOrder(1);
        onPaid = async (ctx, order) => {
            const orderService = server.app.get(OrderService);
            const fulfillment = await orderService.createFulfillment(ctx, {
                lines: order.lines.map(line => ({ orderLineId: line.id, quantity: line.quantity })),
                handler: {
                    code: manualFulfillmentHandler.code,
                    arguments: [
                        { name: 'method', value: 'Test' },
                        { name: 'trackingCode', value: '' },
                    ],
                },
            });
            if (!('id' in fulfillment)) {
                throw new Error(JSON.stringify(fulfillment));
            }
            await orderService.transitionFulfillmentToState(ctx, fulfillment.id, 'Shipped');
        };
        await settle(id);

        expect((await getOrder(id)).state).toBe('Shipped');
        expect((await getHistoryTransitions(id))?.slice(-2)).toEqual([
            'PaymentAuthorized->PaymentSettled',
            'PaymentSettled->Shipped',
        ]);
    });

    it('drops all events of a failed transition to Shipped', async () => {
        const eventBus = server.app.get(EventBus);
        const received: string[] = [];
        const subscription = eventBus.ofType(HookEvent).subscribe(({ name }) => received.push(name));
        const id = await placeOrder(1);
        await fulfill(id, 1, 'Shipped');
        const otherId = await placeOrder(1);
        await fulfill(otherId, 1, 'Shipped');
        const otherPaymentId = (await getOrder(otherId)).payments?.[0].id.replace('T_', '') ?? '';
        let isOuter = true;
        onShipped = async ctx => {
            if (!isOuter) {
                await eventBus.publish(new HookEvent(ctx, 'other order'));
                return;
            }
            isOuter = false;
            const newCtx = await server.app.get(RequestContextService).create({ apiType: 'admin', ctx });
            await eventBus.publish(new HookEvent(newCtx, 'new context'));
            // The other Order moves to Shipped inside this transition, which then fails
            await server.app.get(OrderService).settlePayment(ctx, otherPaymentId);
            throw new Error('The ERP is down');
        };
        await settle(id);
        expect((await getOrder(id)).state).toBe('PaymentSettled');
        expect((await getOrder(otherId)).state).toBe('PaymentAuthorized');

        // This event arrives last, so a wrong event would be in the list before it
        onShipped = ctx => eventBus.publish(new HookEvent(ctx, 'by hand'));
        await transition(id, 'Shipped');
        await expect.poll(() => received.at(-1)).toBe('by hand');
        expect(received).toEqual(['by hand']);
        subscription.unsubscribe();
    });
});
