/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, GlobalFlag, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    CartHoldStockReservationStrategy,
    mergeConfig,
    NoStockReservationStrategy,
    type Order,
    type OrderLine,
    type RequestContext,
    RequestContextService,
    StockReservation,
    StockReservationService,
    type StockReservationStrategy,
    TransactionalConnection,
} from '@vendure/core';
import {
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as graphqlAdmin } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import { adminTransitionToStateDocument, updateProductVariantsDocument } from './graphql/shared-definitions';
import { transitionToStateDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * Delegates to a CartHoldStockReservationStrategy which a test can replace, so that one server
 * can test different hold times and limits.
 */
class SwitchableStockReservationStrategy implements StockReservationStrategy {
    inner: StockReservationStrategy = new CartHoldStockReservationStrategy();

    getReservationExpiry(ctx: RequestContext, order: Order) {
        return this.inner.getReservationExpiry(ctx, order);
    }

    getQuantityToReserve(ctx: RequestContext, order: Order, orderLine: OrderLine) {
        return this.inner.getQuantityToReserve(ctx, order, orderLine);
    }
}

const reservationOrderFragment = graphqlShop(`
    fragment ReservationOrder on Order {
        id
        code
        state
        active
        lines {
            id
            quantity
            stockReservationExpiresAt
            stockReservedQuantity
            productVariant {
                id
            }
        }
    }
`);

const addItemDocument = graphqlShop(
    `
        mutation ReservationAddItem($productVariantId: ID!, $quantity: Int!) {
            addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
                ...ReservationOrder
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
    [reservationOrderFragment],
);

const adjustLineDocument = graphqlShop(
    `
        mutation ReservationAdjustLine($orderLineId: ID!, $quantity: Int!) {
            adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity) {
                ...ReservationOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [reservationOrderFragment],
);

const removeLineDocument = graphqlShop(
    `
        mutation ReservationRemoveLine($orderLineId: ID!) {
            removeOrderLine(orderLineId: $orderLineId) {
                ...ReservationOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [reservationOrderFragment],
);

const removeAllLinesDocument = graphqlShop(`
    mutation ReservationRemoveAllLines {
        removeAllOrderLines {
            ... on Order {
                id
            }
        }
    }
`);

const activeOrderDocument = graphqlShop(
    `
        query ReservationActiveOrder {
            activeOrder {
                ...ReservationOrder
            }
        }
    `,
    [reservationOrderFragment],
);

const productStockLevelDocument = graphqlShop(`
    query ReservationProductStockLevel($id: ID!) {
        product(id: $id) {
            variants {
                id
                stockLevel
            }
        }
    }
`);

const variantReservationsDocument = graphqlAdmin(`
    query ReservationVariant($id: ID!) {
        productVariant(id: $id) {
            id
            stockOnHand
            stockAllocated
            stockReserved
            stockReservations {
                id
                productVariantId
                sellerId
                orderId
                orderLineId
                holder
                quantity
                expiresAt
            }
        }
    }
`);

const releaseReservationDocument = graphqlAdmin(`
    mutation ReservationRelease($id: ID!) {
        releaseStockReservation(id: $id) {
            result
            message
        }
    }
`);

const createSellerDocument = gql`
    mutation ReservationCreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`;

const createProductDocument = gql`
    mutation ReservationCreateProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`;

const createVariantsDocument = gql`
    mutation ReservationCreateVariants($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`;

const createDraftOrderDocument = graphqlAdmin(`
    mutation ReservationCreateDraftOrder {
        createDraftOrder {
            id
        }
    }
`);

// The typed documents do not know the OrderLine custom field of this test
const addItemWithCustomizationDocument = gql`
    mutation ReservationAddItemWithCustomization(
        $productVariantId: ID!
        $quantity: Int!
        $customFields: OrderLineCustomFieldsInput
    ) {
        addItemToOrder(
            productVariantId: $productVariantId
            quantity: $quantity
            customFields: $customFields
        ) {
            ... on Order {
                id
                lines {
                    id
                    quantity
                    stockReservedQuantity
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

const addItemToDraftOrderDocument = graphqlAdmin(`
    mutation ReservationAddItemToDraftOrder($orderId: ID!, $input: AddItemToDraftOrderInput!) {
        addItemToDraftOrder(orderId: $orderId, input: $input) {
            ... on Order {
                id
                lines {
                    id
                    quantity
                    stockReservationExpiresAt
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const GUEST_HOLD_MS = 5 * 60 * 1000;
const CUSTOMER_HOLD_MS = 15 * 60 * 1000;
const CUSTOMER_A = 'hayden.zieme12@hotmail.com';
const CUSTOMER_B = 'trevor_donnelly96@hotmail.com';

describe('Stock reservations', () => {
    const strategy = new SwitchableStockReservationStrategy();
    const testEnvConfig = mergeConfig(testConfig(), {
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod],
        },
        orderOptions: {
            stockReservationStrategy: strategy,
        },
        customFields: {
            OrderLine: [{ name: 'customization', type: 'string', nullable: true }],
        },
    });
    const { server, adminClient } = createTestEnvironment(testEnvConfig);
    const shopApiUrl = () =>
        `http://localhost:${testEnvConfig.apiOptions.port}/${testEnvConfig.apiOptions.shopApiPath}`;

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
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(async () => {
        strategy.inner = new CartHoldStockReservationStrategy();
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockReservation)
            .createQueryBuilder()
            .delete()
            .execute();
    });

    async function setVariantStock(variantId: string, stockOnHand: number, trackInventory = GlobalFlag.TRUE) {
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                {
                    id: variantId,
                    stockOnHand,
                    trackInventory,
                    useGlobalOutOfStockThreshold: false,
                    outOfStockThreshold: 0,
                },
            ],
        });
    }

    async function getVariant(variantId: string) {
        const { productVariant } = await adminClient.query(variantReservationsDocument, { id: variantId });
        return productVariant!;
    }

    /** A shop client with its own session, and an empty cart. */
    async function customerClient(emailAddress: string) {
        const client = guestClient();
        await client.asUserWithCredentials(emailAddress, 'test');
        await client.query(removeAllLinesDocument);
        return client;
    }

    function guestClient() {
        const client = new SimpleGraphQLClient(testEnvConfig, shopApiUrl);
        client.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        return client;
    }

    async function addItem(client: SimpleGraphQLClient, productVariantId: string, quantity: number) {
        const { addItemToOrder } = await client.query(addItemDocument, { productVariantId, quantity });
        return addItemToOrder as any;
    }

    function lineOf(order: any, variantId: string) {
        return order.lines.find((l: any) => l.productVariant.id === variantId);
    }

    function wait(ms: number) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    describe('competing carts', () => {
        it('the first cart reserves the last unit, and the second gets an out-of-stock error', async () => {
            await setVariantStock('T_1', 1);
            const clientA = await customerClient(CUSTOMER_A);
            const clientB = await customerClient(CUSTOMER_B);

            const orderA = await addItem(clientA, 'T_1', 1);
            expect(lineOf(orderA, 'T_1').stockReservedQuantity).toBe(1);

            const resultB = await addItem(clientB, 'T_1', 1);
            expect(resultB.errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect(resultB.quantityAvailable).toBe(0);

            const variant = await getVariant('T_1');
            expect(variant.stockReserved).toBe(1);
            expect(variant.stockReservations.length).toBe(1);
            expect(variant.stockReservations[0].orderId).toBe(orderA.id);
            expect(variant.stockReservations[0].orderLineId).toBe(lineOf(orderA, 'T_1').id);
            expect(variant.stockReservations[0].holder).toBeNull();
            expect(variant.stockReservations[0].sellerId).toBeNull();
        });

        it('an Order does not compete with its own reservation', async () => {
            await setVariantStock('T_1', 2);
            const clientA = await customerClient(CUSTOMER_A);

            await addItem(clientA, 'T_1', 1);
            const orderA = await addItem(clientA, 'T_1', 1);

            expect(lineOf(orderA, 'T_1').quantity).toBe(2);
            expect(lineOf(orderA, 'T_1').stockReservedQuantity).toBe(2);
            expect((await getVariant('T_1')).stockReserved).toBe(2);
        });

        it('two lines of one variant in a cart do not compete, and checkout checks their total', async () => {
            await setVariantStock('T_1', 4);
            const clientA = await customerClient(CUSTOMER_A);
            for (const customization of ['a', 'b']) {
                const { addItemToOrder } = await clientA.query(addItemWithCustomizationDocument, {
                    productVariantId: 'T_1',
                    quantity: 2,
                    customFields: { customization },
                });
                expect(addItemToOrder.errorCode).toBeUndefined();
            }
            expect((await getVariant('T_1')).stockReserved).toBe(4);
            const clientB = await customerClient(CUSTOMER_B);
            expect((await addItem(clientB, 'T_1', 1)).errorCode).toBe('INSUFFICIENT_STOCK_ERROR');

            // Each line alone fits the new stock, their total does not
            await setVariantStock('T_1', 3);
            expect(await proceedToArrangingPayment(clientA)).toBeUndefined();
            const { transitionOrderToState } = await clientA.query(transitionToStateDocument, {
                state: 'ArrangingPayment',
            });
            expect((transitionOrderToState as any).errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
        });

        it('the product stock level excludes the reservations of the own active Order only', async () => {
            await setVariantStock('T_1', 4);
            const clientA = await customerClient(CUSTOMER_A);
            const clientB = await customerClient(CUSTOMER_B);
            await addItem(clientA, 'T_1', 4);

            const stockLevelOf = async (client: SimpleGraphQLClient) => {
                const { product } = await client.query(productStockLevelDocument, { id: 'T_1' });
                return product!.variants.find(v => v.id === 'T_1')!.stockLevel;
            };
            expect(await stockLevelOf(clientA)).toBe('IN_STOCK');
            expect(await stockLevelOf(clientB)).toBe('OUT_OF_STOCK');
        });
    });

    describe('hold time', () => {
        it('a guest cart holds its stock for the guest hold time', async () => {
            await setVariantStock('T_1', 5);
            const before = Date.now();
            const order = await addItem(guestClient(), 'T_1', 1);
            const expiresAt = new Date(lineOf(order, 'T_1').stockReservationExpiresAt).getTime();

            expect(expiresAt).toBeGreaterThanOrEqual(before + GUEST_HOLD_MS - 1000);
            expect(expiresAt).toBeLessThanOrEqual(Date.now() + GUEST_HOLD_MS + 1000);
        });

        it('a signed-in Customer cart holds its stock for the customer hold time', async () => {
            await setVariantStock('T_1', 5);
            const before = Date.now();
            const order = await addItem(await customerClient(CUSTOMER_A), 'T_1', 1);
            const expiresAt = new Date(lineOf(order, 'T_1').stockReservationExpiresAt).getTime();

            expect(expiresAt).toBeGreaterThanOrEqual(before + CUSTOMER_HOLD_MS - 1000);
            expect(expiresAt).toBeLessThanOrEqual(Date.now() + CUSTOMER_HOLD_MS + 1000);
        });

        it('each change to the cart restarts the hold', async () => {
            await setVariantStock('T_1', 5);
            const client = await customerClient(CUSTOMER_A);
            const first = await addItem(client, 'T_1', 1);
            const firstExpiry = new Date(lineOf(first, 'T_1').stockReservationExpiresAt).getTime();

            await wait(1100);
            const { adjustOrderLine } = await client.query(adjustLineDocument, {
                orderLineId: lineOf(first, 'T_1').id,
                quantity: 2,
            });
            const secondExpiry = new Date(lineOf(adjustOrderLine, 'T_1').stockReservationExpiresAt).getTime();

            expect(secondExpiry).toBeGreaterThanOrEqual(firstExpiry + 1000);
        });

        it('a change to one line restarts the hold of every line', async () => {
            await setVariantStock('T_1', 5);
            await setVariantStock('T_2', 5);
            const client = await customerClient(CUSTOMER_A);
            await addItem(client, 'T_1', 1);
            const first = await addItem(client, 'T_2', 1);
            const firstExpiry = new Date(lineOf(first, 'T_1').stockReservationExpiresAt).getTime();

            await wait(1100);
            const { adjustOrderLine } = await client.query(adjustLineDocument, {
                orderLineId: lineOf(first, 'T_2').id,
                quantity: 2,
            });

            const expiry = lineOf(adjustOrderLine, 'T_2').stockReservationExpiresAt;
            expect(lineOf(adjustOrderLine, 'T_1').stockReservationExpiresAt).toBe(expiry);
            expect(new Date(expiry).getTime()).toBeGreaterThanOrEqual(firstExpiry + 1000);
        });

        it('a change to one line updates that line, and refreshes all the other lines in one update', async () => {
            const client = await customerClient(CUSTOMER_A);
            for (const variantId of ['T_1', 'T_2', 'T_3']) {
                await setVariantStock(variantId, 5);
                await addItem(client, variantId, 1);
            }
            const order = await addItem(client, 'T_1', 1);
            const logQuery = vi.spyOn(
                server.app.get(TransactionalConnection).rawConnection.logger,
                'logQuery',
            );
            let queries: string[];
            try {
                await client.query(adjustLineDocument, { orderLineId: lineOf(order, 'T_1').id, quantity: 3 });
                queries = logQuery.mock.calls.map(([query]) => query.trim());
            } finally {
                logQuery.mockRestore();
            }

            const reservationWrites = queries
                .filter(query => /^(INSERT|UPDATE|DELETE)\b/i.test(query) && /stock_reservation/i.test(query))
                .map(query => query.split(' ')[0].toUpperCase());
            expect(reservationWrites).toEqual(['UPDATE', 'UPDATE']);
        });

        it('an expired reservation no longer counts, and checkout checks the stock again', async () => {
            await setVariantStock('T_1', 1);
            const clientA = await customerClient(CUSTOMER_A);
            const clientB = await customerClient(CUSTOMER_B);
            const orderA = await addItem(clientA, 'T_1', 1);
            expect((await addItem(clientB, 'T_1', 1)).errorCode).toBe('INSUFFICIENT_STOCK_ERROR');

            // A change restarts the hold, now with a short time. The second cart was refused during the
            // long one, so a slow database can't end the hold before that.
            strategy.inner = new CartHoldStockReservationStrategy({
                guestHoldTime: 1000,
                customerHoldTime: 1000,
            });
            await clientA.query(adjustLineDocument, {
                orderLineId: lineOf(orderA, 'T_1').id,
                quantity: 1,
            });
            await vi.waitFor(async () => expect((await getVariant('T_1')).stockReserved).toBe(0), {
                timeout: 10_000,
                interval: 250,
            });
            const { activeOrder } = await clientA.query(activeOrderDocument);
            expect(lineOf(activeOrder, 'T_1').stockReservationExpiresAt).toBeNull();

            // The unit is saleable again, so the second cart can take it
            strategy.inner = new CartHoldStockReservationStrategy();
            const orderB = await addItem(clientB, 'T_1', 1);
            expect(lineOf(orderB, 'T_1').stockReservedQuantity).toBe(1);

            // The first cart's checkout checks the stock again, and fails
            expect(await proceedToArrangingPayment(clientA)).toBeUndefined();
            const { transitionOrderToState } = await clientA.query(transitionToStateDocument, {
                state: 'ArrangingPayment',
            });
            // The line has no saleable stock left, so the line check refuses the checkout
            expect((transitionOrderToState as any).errorCode).toBe('ORDER_LINES_NOT_PURCHASABLE_ERROR');
            expect((transitionOrderToState as any).lines[0].reason).toBe('OUT_OF_STOCK');
        });

        it('checkout after expiry renews the reservation when there is stock', async () => {
            strategy.inner = new CartHoldStockReservationStrategy({
                guestHoldTime: 1000,
                customerHoldTime: 1000,
            });
            await setVariantStock('T_1', 1);
            const clientA = await customerClient(CUSTOMER_A);
            await addItem(clientA, 'T_1', 1);
            await wait(1500);
            expect((await getVariant('T_1')).stockReserved).toBe(0);

            strategy.inner = new CartHoldStockReservationStrategy();
            await proceedToArrangingPayment(clientA);
            expect((await getVariant('T_1')).stockReserved).toBe(1);

            // Leave the Order free for the next tests
            await clientA.query(transitionToStateDocument, { state: 'AddingItems' });
        });
    });

    describe('maximum reserved quantity per order line', () => {
        it('accepts the line, and reserves only the maximum', async () => {
            strategy.inner = new CartHoldStockReservationStrategy({ maxReservedQuantityPerOrderLine: 2 });
            await setVariantStock('T_4', 5);
            const clientA = await customerClient(CUSTOMER_A);
            const clientB = await customerClient(CUSTOMER_B);

            const orderA = await addItem(clientA, 'T_4', 4);
            expect(lineOf(orderA, 'T_4').quantity).toBe(4);
            expect(lineOf(orderA, 'T_4').stockReservedQuantity).toBe(2);
            expect((await getVariant('T_4')).stockReserved).toBe(2);

            // 3 of the 5 units are not reserved
            const resultB = await addItem(clientB, 'T_4', 4);
            expect(resultB.errorCode).toBe('INSUFFICIENT_STOCK_ERROR');
            expect(resultB.quantityAvailable).toBe(3);
        });

        it('a higher maximum resizes every line on the next change', async () => {
            strategy.inner = new CartHoldStockReservationStrategy({ maxReservedQuantityPerOrderLine: 1 });
            const client = await customerClient(CUSTOMER_A);
            await setVariantStock('T_1', 5);
            await setVariantStock('T_2', 5);
            await setVariantStock('T_3', 5);
            await addItem(client, 'T_1', 3);
            await addItem(client, 'T_2', 2);
            const order = await addItem(client, 'T_3', 2);

            strategy.inner = new CartHoldStockReservationStrategy();
            const { adjustOrderLine } = await client.query(adjustLineDocument, {
                orderLineId: lineOf(order, 'T_1').id,
                quantity: 4,
            });

            expect(lineOf(adjustOrderLine, 'T_1').stockReservedQuantity).toBe(4);
            expect(lineOf(adjustOrderLine, 'T_2').stockReservedQuantity).toBe(2);
            expect(lineOf(adjustOrderLine, 'T_3').stockReservedQuantity).toBe(2);
        });
    });

    describe('release', () => {
        it('on line removal', async () => {
            await setVariantStock('T_1', 5);
            const client = await customerClient(CUSTOMER_A);
            const order = await addItem(client, 'T_1', 2);
            expect((await getVariant('T_1')).stockReserved).toBe(2);

            await client.query(removeLineDocument, { orderLineId: lineOf(order, 'T_1').id });
            expect((await getVariant('T_1')).stockReserved).toBe(0);
        });

        it('on quantity decrease', async () => {
            await setVariantStock('T_1', 5);
            const client = await customerClient(CUSTOMER_A);
            const order = await addItem(client, 'T_1', 3);

            await client.query(adjustLineDocument, { orderLineId: lineOf(order, 'T_1').id, quantity: 1 });
            expect((await getVariant('T_1')).stockReserved).toBe(1);
        });

        it('on cancellation', async () => {
            await setVariantStock('T_1', 5);
            const order = await addItem(guestClient(), 'T_1', 2);
            expect((await getVariant('T_1')).stockReserved).toBe(2);

            const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
                id: order.id,
                state: 'Cancelled',
            });
            expect((transitionOrderToState as any).state).toBe('Cancelled');
            expect((await getVariant('T_1')).stockReserved).toBe(0);
        });

        it('on order placement, where the allocation replaces the reservation', async () => {
            await setVariantStock('T_2', 3);
            const client = await customerClient(CUSTOMER_B);
            await addItem(client, 'T_2', 2);
            expect((await getVariant('T_2')).stockReserved).toBe(2);

            await proceedToArrangingPayment(client);
            const placed = await addPaymentToOrder(client, testSuccessfulPaymentMethod);
            expect(placed.state).toBe('PaymentSettled');

            const variant = await getVariant('T_2');
            expect(variant.stockReserved).toBe(0);
            expect(variant.stockAllocated).toBe(2);
        });

        it('with the releaseStockReservation mutation', async () => {
            await setVariantStock('T_1', 5);
            await addItem(await customerClient(CUSTOMER_A), 'T_1', 2);
            const [reservation] = (await getVariant('T_1')).stockReservations;

            const { releaseStockReservation } = await adminClient.query(releaseReservationDocument, {
                id: reservation.id,
            });
            expect(releaseStockReservation.result).toBe('DELETED');
            expect((await getVariant('T_1')).stockReserved).toBe(0);
        });

        it('not with the mutation in a Store which does not have the variant', async () => {
            await setVariantStock('T_1', 5);
            await addItem(await customerClient(CUSTOMER_A), 'T_1', 2);
            const [reservation] = (await getVariant('T_1')).stockReservations;
            const { storeId } = await createStore(adminClient, {
                code: 'other-channel',
                token: 'other-channel-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });

            // The Store is selected by its Channel token, then by the Store header, which takes its id
            adminClient.setChannelToken('other-channel-token');
            try {
                const { releaseStockReservation } = await adminClient.query(releaseReservationDocument, {
                    id: reservation.id,
                });
                expect(releaseStockReservation.result).toBe('NOT_DELETED');
                adminClient.setChannelToken(null);
                adminClient.setStoreHeader(storeId);
                const byHeader = await adminClient.query(releaseReservationDocument, { id: reservation.id });
                expect(byHeader.releaseStockReservation.result).toBe('NOT_DELETED');
            } finally {
                adminClient.setStoreHeader(undefined);
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            }
            expect((await getVariant('T_1')).stockReserved).toBe(2);
        });

        it('in a Seller context, only the reservations of the Seller', async () => {
            const { createSeller } = await adminClient.query(createSellerDocument, {
                input: { name: 'Reserving Seller' },
            });
            adminClient.setChannelToken(null);
            adminClient.setSellerHeader(createSeller.id);
            try {
                // A Product created in a Seller context is the Seller's
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Seller pan',
                                slug: 'seller-pan',
                                description: '',
                            },
                        ],
                    },
                });
                const { createProductVariants } = await adminClient.query(createVariantsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: 'SELLER-PAN',
                            prices: [],
                            optionIds: [],
                            translations: [{ languageCode: LanguageCode.en, name: 'Seller pan' }],
                        },
                    ],
                });
                const variantId: string = createProductVariants[0].id;
                const repository = server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(StockReservation);
                const expiresAt = new Date(Date.now() + 60_000);
                const dbId = (id: string) => Number(id.replace('T_', ''));
                const [sellerReservation, shopReservation] = await repository.save([
                    new StockReservation({
                        productVariantId: dbId(variantId),
                        sellerId: dbId(createSeller.id),
                        holder: 'seller-hold',
                        quantity: 2,
                        expiresAt,
                    }),
                    new StockReservation({
                        productVariantId: dbId(variantId),
                        sellerId: null,
                        holder: 'shop-hold',
                        quantity: 3,
                        expiresAt,
                    }),
                ]);

                const variant = await getVariant(variantId);
                expect(variant.stockReserved).toBe(2);
                expect(variant.stockReservations.map(r => r.holder)).toEqual(['seller-hold']);

                const refused = await adminClient.query(releaseReservationDocument, {
                    id: `T_${shopReservation.id}`,
                });
                expect(refused.releaseStockReservation.result).toBe('NOT_DELETED');
                const released = await adminClient.query(releaseReservationDocument, {
                    id: `T_${sellerReservation.id}`,
                });
                expect(released.releaseStockReservation.result).toBe('DELETED');
                expect((await repository.find()).map(r => r.holder)).toEqual(['shop-hold']);
            } finally {
                adminClient.setSellerHeader(undefined);
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            }
        });
    });

    describe('what does not reserve', () => {
        it('an untracked variant', async () => {
            await setVariantStock('T_3', 0, GlobalFlag.FALSE);
            const order = await addItem(await customerClient(CUSTOMER_A), 'T_3', 3);

            expect(lineOf(order, 'T_3').quantity).toBe(3);
            expect(lineOf(order, 'T_3').stockReservedQuantity).toBeNull();
            expect((await getVariant('T_3')).stockReserved).toBe(0);
        });

        it('a Draft Order', async () => {
            await setVariantStock('T_1', 5);
            const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
            const { addItemToDraftOrder } = await adminClient.query(addItemToDraftOrderDocument, {
                orderId: createDraftOrder.id,
                input: { productVariantId: 'T_1', quantity: 2 },
            });

            expect((addItemToDraftOrder as any).lines[0].stockReservationExpiresAt).toBeNull();
            expect((await getVariant('T_1')).stockReserved).toBe(0);
        });

        it('an Order for which the strategy returns no expiry, which releases its reservations', async () => {
            await setVariantStock('T_1', 5);
            const client = await customerClient(CUSTOMER_A);
            const order = await addItem(client, 'T_1', 1);
            expect((await getVariant('T_1')).stockReserved).toBe(1);

            strategy.inner = {
                getReservationExpiry: () => undefined,
                getQuantityToReserve: (ctx, o, orderLine) => orderLine.quantity,
            };
            const { adjustOrderLine } = await client.query(adjustLineDocument, {
                orderLineId: lineOf(order, 'T_1').id,
                quantity: 2,
            });

            expect(lineOf(adjustOrderLine, 'T_1').stockReservedQuantity).toBeNull();
            expect((await getVariant('T_1')).stockReserved).toBe(0);
        });

        it('an Order which reserved nothing reserves every line on the next change', async () => {
            strategy.inner = new NoStockReservationStrategy();
            const client = await customerClient(CUSTOMER_A);
            await setVariantStock('T_1', 5);
            await setVariantStock('T_2', 5);
            await addItem(client, 'T_1', 1);
            const order = await addItem(client, 'T_2', 2);
            expect(lineOf(order, 'T_2').stockReservedQuantity).toBeNull();

            strategy.inner = new CartHoldStockReservationStrategy();
            const { adjustOrderLine } = await client.query(adjustLineDocument, {
                orderLineId: lineOf(order, 'T_1').id,
                quantity: 3,
            });

            expect(lineOf(adjustOrderLine, 'T_1').stockReservedQuantity).toBe(3);
            expect(lineOf(adjustOrderLine, 'T_2').stockReservedQuantity).toBe(2);
        });
    });

    describe('StockReservationService', () => {
        async function adminCtx() {
            return server.app.get(RequestContextService).create({ apiType: 'admin' });
        }

        it('holds stock until a date, and releases the hold', async () => {
            await setVariantStock('T_1', 3);
            const service = server.app.get(StockReservationService);
            const ctx = await adminCtx();

            const held = await service.holdStock(ctx, {
                holder: 'quote:1',
                expiresAt: new Date(Date.now() + 60_000),
                lines: [{ productVariantId: 1, quantity: 5 }],
            });
            // The service takes database ids, not the encoded ids of the API
            expect(held).toEqual([{ productVariantId: 1, sellerId: null, requested: 5, held: 3 }]);
            const variant = await getVariant('T_1');
            expect(variant.stockReserved).toBe(3);
            expect(variant.stockReservations[0].holder).toBe('quote:1');

            const client = await customerClient(CUSTOMER_A);
            expect((await addItem(client, 'T_1', 1)).errorCode).toBe('INSUFFICIENT_STOCK_ERROR');

            await service.releaseHold(ctx, 'quote:1');
            expect((await getVariant('T_1')).stockReserved).toBe(0);
            expect(lineOf(await addItem(client, 'T_1', 1), 'T_1').stockReservedQuantity).toBe(1);
        });

        it('holding again with the same holder replaces the hold', async () => {
            await setVariantStock('T_1', 3);
            const service = server.app.get(StockReservationService);
            const ctx = await adminCtx();
            const input = {
                holder: 'quote:2',
                expiresAt: new Date(Date.now() + 60_000),
                lines: [{ productVariantId: 1, quantity: 2 }],
            };

            await service.holdStock(ctx, input);
            const held = await service.holdStock(ctx, input);
            expect(held[0].held).toBe(2);
            expect((await getVariant('T_1')).stockReserved).toBe(2);
        });

        it('deleteExpired() deletes only expired reservations', async () => {
            await setVariantStock('T_1', 5);
            const service = server.app.get(StockReservationService);
            const ctx = await adminCtx();
            await service.holdStock(ctx, {
                holder: 'expired',
                expiresAt: new Date(Date.now() - 1000),
                lines: [{ productVariantId: 1, quantity: 1 }],
            });
            await service.holdStock(ctx, {
                holder: 'active',
                expiresAt: new Date(Date.now() + 60_000),
                lines: [{ productVariantId: 1, quantity: 1 }],
            });

            expect(await service.deleteExpired(ctx)).toBe(1);
            const remaining = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(StockReservation)
                .find();
            expect(remaining.map(r => r.holder)).toEqual(['active']);
        });
    });
});
