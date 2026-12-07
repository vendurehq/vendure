/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { GlobalFlag } from '@vendure/common/lib/generated-types';
import {
    CartHoldStockReservationStrategy,
    EventBus,
    LocationWithQuantity,
    manualFulfillmentHandler,
    mergeConfig,
    MultiChannelStockLocationStrategy,
    type OrderLine,
    type ProductVariant,
    type RequestContext,
    RequestContextService,
    type StockComponent,
    type StockComponentStrategy,
    type StockLocation,
    StockReservation,
    StockReservationService,
    StockShortfallEvent,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, SimpleGraphQLClient } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as graphqlAdmin } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import {
    addManualPaymentToOrderDocument,
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createFulfillmentDocument,
    modifyOrderDocument,
    transitFulfillmentDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { transitionToStateDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

// The database ids of the variants of e2e-products-stock-control.csv
const KIT = 'T_1';
const A = 'T_5';
const B = 'T_6';
const C = 'T_7';
const KIT_COMPONENTS: StockComponent[] = [
    { productVariantId: 5, quantity: 1 },
    { productVariantId: 6, quantity: 2 },
];

/**
 * Gives the variant KIT the components A ×1 and B ×2. A test can change them.
 */
class TestStockComponentStrategy implements StockComponentStrategy {
    kitComponents = KIT_COMPONENTS;

    getStockComponents(ctx: RequestContext, productVariant: ProductVariant): StockComponent[] {
        return String(productVariant.id) === '1'
            ? this.kitComponents
            : [{ productVariantId: productVariant.id, quantity: 1 }];
    }
}

/**
 * Records the lines which the StockLocationStrategy is asked to allocate.
 */
class SpyStockLocationStrategy extends MultiChannelStockLocationStrategy {
    allocations: Array<{ orderLineId: string; productVariantId: string; quantity: number }> = [];

    forAllocation(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
    ): Promise<LocationWithQuantity[]> {
        this.allocations.push({
            orderLineId: String(orderLine.id),
            productVariantId: String(orderLine.productVariantId),
            quantity,
        });
        return super.forAllocation(ctx, stockLocations, orderLine, quantity);
    }
}

const orderFragment = graphqlShop(`
    fragment ComponentsOrder on Order {
        id
        code
        state
        lines {
            id
            quantity
            stockReservedQuantity
            productVariant {
                id
            }
        }
    }
`);

const addItemDocument = graphqlShop(
    `
        mutation ComponentsAddItem($productVariantId: ID!, $quantity: Int!) {
            addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
                ...ComponentsOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
                ... on InsufficientStockError {
                    quantityAvailable
                }
            }
        }
    `,
    [orderFragment],
);

const removeAllLinesDocument = graphqlShop(`
    mutation ComponentsRemoveAllLines {
        removeAllOrderLines {
            ... on Order {
                id
            }
        }
    }
`);

const variantStockDocument = graphqlAdmin(`
    query ComponentsVariantStock($id: ID!) {
        productVariant(id: $id) {
            id
            name
            stockOnHand
            stockAllocated
            stockReserved
        }
    }
`);

// SQLite and SQL.js have no row locks
const describeRowLocks = !process.env.DB || process.env.DB === 'sqljs' ? describe.skip : describe;

const CUSTOMER_A = 'hayden.zieme12@hotmail.com';
const CUSTOMER_B = 'trevor_donnelly96@hotmail.com';

type Stock = { stockOnHand: number; stockAllocated: number; stockReserved: number };

describe('Stock components', () => {
    const componentStrategy = new TestStockComponentStrategy();
    const locationStrategy = new SpyStockLocationStrategy();
    const testEnvConfig = mergeConfig(testConfig(), {
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod],
        },
        catalogOptions: {
            stockComponentStrategy: componentStrategy,
            stockLocationStrategy: locationStrategy,
        },
        orderOptions: {
            stockReservationStrategy: new CartHoldStockReservationStrategy(),
        },
    });
    const { server, adminClient } = createTestEnvironment(testEnvConfig);
    const shopApiUrl = `http://localhost:${testEnvConfig.apiOptions.port}/${testEnvConfig.apiOptions.shopApiPath}`;

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-stock-control.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(async () => {
        componentStrategy.kitComponents = KIT_COMPONENTS;
        locationStrategy.allocations = [];
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockReservation)
            .createQueryBuilder()
            .delete()
            .execute();
        // The stock which is free for sale; earlier tests leave allocations behind
        await setFreeStock(A, 10);
        await setFreeStock(B, 10);
        await setFreeStock(C, 10);
        await setFreeStock(KIT, 100);
    });

    async function getStock(variantId: string): Promise<Stock & { name: string }> {
        const { productVariant } = await adminClient.query(variantStockDocument, { id: variantId });
        return productVariant!;
    }

    /** Sets the stockOnHand so that `free` units are not allocated. */
    async function setFreeStock(variantId: string, free: number, trackInventory = GlobalFlag.TRUE) {
        const { stockAllocated } = await getStock(variantId);
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                {
                    id: variantId,
                    stockOnHand: stockAllocated + free,
                    trackInventory,
                    useGlobalOutOfStockThreshold: false,
                    outOfStockThreshold: 0,
                },
            ],
        });
    }

    async function snapshot() {
        const result: Record<string, Stock> = {};
        for (const id of [KIT, A, B, C]) {
            const { stockOnHand, stockAllocated, stockReserved } = await getStock(id);
            result[id] = { stockOnHand, stockAllocated, stockReserved };
        }
        return result;
    }

    /** The change of each figure since `before`, with the unchanged figures left out. */
    async function changesSince(before: Record<string, Stock>) {
        const after = await snapshot();
        const changes: Record<string, Partial<Stock>> = {};
        for (const id of Object.keys(after)) {
            for (const key of Object.keys(after[id]) as Array<keyof Stock>) {
                const delta = after[id][key] - before[id][key];
                if (delta !== 0) {
                    changes[id] = { ...changes[id], [key]: delta };
                }
            }
        }
        return changes;
    }

    /** A shop client with its own session, and an empty cart. */
    async function customerClient(emailAddress: string) {
        const client = new SimpleGraphQLClient(testEnvConfig, shopApiUrl);
        await client.asUserWithCredentials(emailAddress, 'test');
        await client.query(removeAllLinesDocument);
        return client;
    }

    async function addItem(client: SimpleGraphQLClient, productVariantId: string, quantity: number) {
        const { addItemToOrder } = await client.query(addItemDocument, { productVariantId, quantity });
        return addItemToOrder as any;
    }

    function lineOf(order: any, variantId: string) {
        return order.lines.find((l: any) => l.productVariant.id === variantId);
    }

    async function placeOrder(items: Array<[string, number]>) {
        const client = await customerClient(CUSTOMER_A);
        for (const [variantId, quantity] of items) {
            expect((await addItem(client, variantId, quantity)).errorCode).toBeUndefined();
        }
        await proceedToArrangingPayment(client);
        const order = (await addPaymentToOrder(client, testSuccessfulPaymentMethod)) as any;
        expect(order.state).toBe('PaymentSettled');
        return order as { id: string; code: string; lines: Array<{ id: string; quantity: number }> };
    }

    async function fulfil(lines: Array<{ id: string; quantity: number }>) {
        const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
            input: {
                lines: lines.map(l => ({ orderLineId: l.id, quantity: l.quantity })),
                handler: {
                    code: manualFulfillmentHandler.code,
                    arguments: [
                        { name: 'method', value: 'test method' },
                        { name: 'trackingCode', value: 'ABC123' },
                    ],
                },
            },
        });
        return addFulfillmentToOrder as any;
    }

    async function cancel(orderId: string, orderLineId: string, quantity: number) {
        const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
            input: { orderId, lines: [{ orderLineId, quantity }], reason: 'test' },
        });
        expect((cancelOrder as any).errorCode).toBeUndefined();
    }

    describe('saleable stock', () => {
        it('is limited by the scarcest component', async () => {
            await setFreeStock(B, 6);
            const client = await customerClient(CUSTOMER_A);

            const result = await addItem(client, KIT, 5);

            expect(result.errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect(result.quantityAvailable).toBe(3);
        });

        it('is not limited by a component which does not track inventory', async () => {
            await setFreeStock(B, 0, GlobalFlag.FALSE);
            const client = await customerClient(CUSTOMER_A);

            const result = await addItem(client, KIT, 11);

            expect(result.errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect(result.quantityAvailable).toBe(10);
        });

        it('with the default strategy, a variant uses its own stock', async () => {
            componentStrategy.kitComponents = [{ productVariantId: 1, quantity: 1 }];
            await setFreeStock(KIT, 2);
            const client = await customerClient(CUSTOMER_A);

            const result = await addItem(client, KIT, 3);

            expect(result.quantityAvailable).toBe(2);
        });
    });

    describe('cart reservations', () => {
        it('reserve the components, in whole units of the variant', async () => {
            await setFreeStock(B, 5);
            const before = await snapshot();
            const client = await customerClient(CUSTOMER_A);

            const order = await addItem(client, KIT, 2);

            expect(lineOf(order, KIT).stockReservedQuantity).toBe(2);
            expect(await changesSince(before)).toEqual({
                [A]: { stockReserved: 1 * 2 },
                [B]: { stockReserved: 2 * 2 },
            });
        });

        it('limit a second cart to what the components have left', async () => {
            await setFreeStock(B, 6);
            const clientA = await customerClient(CUSTOMER_A);
            const clientB = await customerClient(CUSTOMER_B);
            await addItem(clientA, KIT, 2);

            const result = await addItem(clientB, KIT, 2);

            expect(result.errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect(result.quantityAvailable).toBe(1);
        });

        it('hold whole units of the variant outside an Order', async () => {
            await setFreeStock(B, 5);
            const held = await server.app
                .get(StockReservationService)
                .holdStock(await server.app.get(RequestContextService).create({ apiType: 'admin' }), {
                    holder: 'test:kit',
                    expiresAt: new Date(Date.now() + 60_000),
                    lines: [{ productVariantId: 1, quantity: 3 }],
                });

            expect(held[0].held).toBe(2);
            expect((await getStock(A)).stockReserved).toBe(2);
            expect((await getStock(B)).stockReserved).toBe(4);
        });
    });

    describe('a variant and its component in one cart', () => {
        it('share the stock of the component when added', async () => {
            await setFreeStock(B, 6);
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, B, 4);

            const result = await addItem(client, KIT, 2);

            expect(result.quantityAvailable).toBe(1);
        });

        it('share the stock of the component at checkout', async () => {
            await setFreeStock(B, 6);
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, KIT, 1);
            await addItem(client, B, 4);
            await setFreeStock(B, 5);

            await proceedToArrangingPayment(client);
            const { transitionOrderToState } = await client.query(transitionToStateDocument, {
                state: 'ArrangingPayment',
            });

            expect((transitionOrderToState as any).errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
            expect((transitionOrderToState as any).transitionError).toContain((await getStock(KIT)).name);
        });
    });

    describe('stock movements', () => {
        it('placement allocates the components, with one StockLocationStrategy call each', async () => {
            const before = await snapshot();

            const order = await placeOrder([[KIT, 2]]);

            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 2 },
                [B]: { stockAllocated: 4 },
            });
            expect(locationStrategy.allocations).toEqual([
                { orderLineId: order.lines[0].id.replace('T_', ''), productVariantId: '5', quantity: 2 },
                { orderLineId: order.lines[0].id.replace('T_', ''), productVariantId: '6', quantity: 4 },
            ]);
        });

        it('fulfilment sells the components, and is refused when a component is short', async () => {
            const order = await placeOrder([[KIT, 2]]);
            const before = await snapshot();
            await adminClient.query(updateProductVariantsDocument, { input: [{ id: B, stockOnHand: 3 }] });

            const refused = await fulfil(order.lines);

            expect(refused.errorCode).toBe('INSUFFICIENT_STOCK_ON_HAND_ERROR');
            expect(refused.message).toContain((await getStock(B)).name);

            await setFreeStock(B, 10);
            const fulfilment = await fulfil(order.lines);

            expect(fulfilment.state).toBe('Pending');
            const changes = await changesSince(before);
            expect(changes[A]).toEqual({ stockOnHand: -2, stockAllocated: -2 });
            expect(changes[B].stockAllocated).toBe(-4);
            expect(changes[KIT]).toBeUndefined();
        });

        it('cancellation before fulfilment releases the components', async () => {
            const order = await placeOrder([[KIT, 3]]);
            const before = await snapshot();

            await cancel(order.id, order.lines[0].id, 1);

            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: -1 },
                [B]: { stockAllocated: -2 },
            });

            await cancel(order.id, order.lines[0].id, 2);

            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: -3 },
                [B]: { stockAllocated: -6 },
            });
        });

        it('cancellation after fulfilment returns the components', async () => {
            const order = await placeOrder([[KIT, 2]]);
            await fulfil(order.lines);
            const before = await snapshot();

            await cancel(order.id, order.lines[0].id, 1);

            expect(await changesSince(before)).toEqual({
                [A]: { stockOnHand: 1 },
                [B]: { stockOnHand: 2 },
            });
        });

        it('a cancelled fulfilment allocates the components again', async () => {
            const order = await placeOrder([[KIT, 2]]);
            const before = await snapshot();
            const fulfilment = await fulfil(order.lines);

            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfilment.id,
                state: 'Cancelled',
            });

            expect((transitionFulfillmentToState as any).state).toBe('Cancelled');
            expect(await changesSince(before)).toEqual({});
        });

        it('a modification which adds units allocates the components', async () => {
            const order = await placeOrder([[KIT, 1]]);
            const before = await snapshot();

            await modifyLine(order.id, order.lines[0].id, 2);

            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 1 },
                [B]: { stockAllocated: 2 },
            });
        });

        it('a component which falls short is reported, and its release changes only what was allocated', async () => {
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, KIT, 2);
            await proceedToArrangingPayment(client);
            // Another sale takes stock of B between the checkout and the payment
            await setFreeStock(B, 1);
            const events: StockShortfallEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(StockShortfallEvent)
                .subscribe(e => events.push(e));
            const before = await snapshot();
            let order: any;
            try {
                order = await addPaymentToOrder(client, testSuccessfulPaymentMethod);
                // Events are published after the transaction commits
                await new Promise(resolve => setTimeout(resolve, 500));
            } finally {
                subscription.unsubscribe();
            }

            expect(order.state).toBe('PaymentSettled');
            expect(events.flatMap(e => e.shortfalls)).toEqual([
                expect.objectContaining({ productVariantId: 6, requested: 4, allocated: 1 }),
            ]);
            // The allocation replaces the reservation of the cart
            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 2, stockReserved: -2 },
                [B]: { stockAllocated: 1, stockReserved: -4 },
            });

            // Releases the allocated unit of B first, then what fell short
            await cancel(order.id, order.lines[0].id, 1);

            expect(await changesSince(before)).toEqual({
                [A]: { stockAllocated: 1, stockReserved: -2 },
                [B]: { stockReserved: -4 },
            });
        });
    });

    describe('components fixed at allocation', () => {
        it('a change of the components after placement moves the original components', async () => {
            const order = await placeOrder([[KIT, 3]]);
            componentStrategy.kitComponents = [{ productVariantId: 7, quantity: 1 }];
            const before = await snapshot();

            // Allocates 1 more, releases 1, sells 3, then returns 1 of them
            await modifyLine(order.id, order.lines[0].id, 4);
            await cancel(order.id, order.lines[0].id, 1);
            await fulfil([{ id: order.lines[0].id, quantity: 3 }]);
            await cancel(order.id, order.lines[0].id, 1);

            expect(await changesSince(before)).toEqual({
                [A]: { stockOnHand: -3 + 1, stockAllocated: 1 - 1 - 3 },
                [B]: { stockOnHand: (-3 + 1) * 2, stockAllocated: (1 - 1 - 3) * 2 },
            });
        });
    });

    describeRowLocks('concurrent carts', () => {
        it('cannot reserve the same units of a component at once', async () => {
            await setFreeStock(B, 2);
            const clientA = await customerClient(CUSTOMER_A);
            const clientB = await customerClient(CUSTOMER_B);

            // On MariaDB the waiting transaction may be aborted instead of refused
            const results = await Promise.all(
                [clientA, clientB].map(client =>
                    addItem(client, KIT, 1).catch(() => ({ errorCode: 'ABORTED' })),
                ),
            );

            expect(results.filter(r => r.errorCode === undefined).length).toBe(1);
            expect((await getStock(B)).stockReserved).toBe(2);
        });
    });

    /** Changes the quantity of a placed line, and pays the difference. */
    async function modifyLine(orderId: string, orderLineId: string, quantity: number) {
        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
        const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
            input: { dryRun: false, orderId, adjustOrderLines: [{ orderLineId, quantity }] },
        });
        expect((modifyOrder as any).errorCode).toBeUndefined();
        await adminClient.query(adminTransitionToStateDocument, {
            id: orderId,
            state: 'ArrangingAdditionalPayment',
        });
        await adminClient.query(addManualPaymentToOrderDocument, {
            input: { orderId, method: 'test', transactionId: 'components', metadata: {} },
        });
        const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
            id: orderId,
            state: 'PaymentSettled',
        });
        expect((transitionOrderToState as any).state).toBe('PaymentSettled');
    }
});
