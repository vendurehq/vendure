/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { mergeConfig, Order, OrderLine, StockLevel, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { listSellerOffers } from './utils/seller-offers';

// An aggregate Order has the lines of several Sellers and of the shop. Each seller Order is in charge
// of the lines of its Seller, and the aggregate Order follows it.
describe('Seller Orders and their aggregate Order', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [MultivendorPlugin.init({ platformFeePercent: 10 })] }),
    );
    let bobId: string;
    let aliceId: string;

    const admin = (doc: string, variables?: any): Promise<any> => adminClient.query(gql(doc), variables);
    const shop = (doc: string, variables?: any): Promise<any> => shopClient.query(gql(doc), variables);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        [bobId, aliceId] = [await registerSeller('Bob'), await registerSeller('Alice')];
        for (const sellerId of [bobId, aliceId]) {
            await listSellerOffers(server, adminClient, { seller: { sellerId }, variantIds: ['T_1'] });
        }
        const { stockLocations } = await admin(`{ stockLocations { items { id } } }`);
        await admin(
            `mutation ($input: [UpdateProductVariantInput!]!) { updateProductVariants(input: $input) { id } }`,
            {
                input: [
                    {
                        id: 'T_1',
                        trackInventory: 'TRUE',
                        stockLevels: stockLocations.items.map((location: any) => ({
                            stockLocationId: location.id,
                            stockOnHand: 100,
                        })),
                    },
                ],
            },
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(() => server.destroy());

    beforeEach(async () => {
        await adminClient.asSuperAdmin();
    });

    async function registerSeller(name: string): Promise<string> {
        const { registerNewSeller } = await shop(
            `mutation ($input: RegisterSellerInput!) { registerNewSeller(input: $input) { id } }`,
            {
                input: {
                    shopName: name,
                    seller: {
                        firstName: name,
                        lastName: 'Seller',
                        emailAddress: `${name.toLowerCase()}@example.com`,
                        password: 'test',
                    },
                },
            },
        );
        return registerNewSeller.id;
    }

    async function stock() {
        const levels = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockLevel)
            .find({ where: { productVariantId: 1 } });
        return {
            allocated: levels.reduce((sum, level) => sum + level.stockAllocated, 0),
            onHand: levels.reduce((sum, level) => sum + level.stockOnHand, 0),
        };
    }

    const loadOrder = async (id: string) => {
        const { order } = await admin(
            `query ($id: ID!) {
                order(id: $id) { ...Part customer { id } sellerOrders { ...Part seller { name } discounts { amount } } }
            }
            fragment Part on Order {
                id code state active totalWithTax shippingWithTax
                lines { id quantity sellerId linePriceWithTax }
                surcharges { description }
                payments { id amount refunds { id total state transactionId lines { orderLineId quantity } } }
            }`,
            { id },
        );
        return {
            ...order,
            own: order.lines.find((line: any) => line.sellerId == null),
            bobsLine: order.lines.find((line: any) => line.sellerId === bobId),
            bob: order.sellerOrders.find((part: any) => part.seller.name === 'Bob'),
            alice: order.sellerOrders.find((part: any) => part.seller.name === 'Alice'),
        };
    };

    /** Places a paid Order of the same tracked variant: `own` units of the shop, and those of Sellers. */
    async function placeOrder({ own = 0, bob = 0, alice = 0 }) {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        for (const [quantity, sellerId] of [
            [own, undefined],
            [bob, bobId],
            [alice, aliceId],
        ] as const) {
            if (quantity) {
                await shop(
                    `mutation ($quantity: Int!, $sellerId: ID) {
                        addItemToOrder(productVariantId: "T_1", quantity: $quantity, sellerId: $sellerId) { __typename }
                    }`,
                    { quantity, sellerId },
                );
            }
        }
        await shop(
            `mutation { setOrderShippingAddress(input: { streetLine1: "x", countryCode: "GB" }) { __typename } }`,
        );
        const { eligibleShippingMethods } = await shop(`{ eligibleShippingMethods { id code } }`);
        const methods = eligibleShippingMethods.filter((m: any) => m.code !== 'express-shipping');
        await shop(
            `mutation ($methods: [ShippingMethodSelectionInput!]!) {
                setOrderShippingMethod(shippingMethods: $methods) { __typename }
            }`,
            { methods: methods.map((m: any) => ({ shippingMethodId: m.id })) },
        );
        await shop(`mutation { transitionOrderToState(state: "ArrangingPayment") { __typename } }`);
        const { addPaymentToOrder } = await shop(
            `mutation ($method: String!) {
                addPaymentToOrder(input: { method: $method, metadata: {} }) {
                    ... on Order { id } ... on ErrorResult { message }
                }
            }`,
            { method: CONNECTED_PAYMENT_METHOD_CODE },
        );
        return loadOrder(addPaymentToOrder.id);
    }

    const allUnits = (lines: any[]) =>
        lines.map((line: any) => ({ orderLineId: line.id, quantity: line.quantity }));

    const fulfill = async (lines: any[]) =>
        (
            await admin(
                `mutation ($lines: [OrderLineInput!]!) {
                    addFulfillmentToOrder(input: {
                        lines: $lines
                        handler: { code: "manual-fulfillment", arguments: [{ name: "method", value: "Post" }] }
                    }) { ... on Fulfillment { id } ... on ErrorResult { message } }
                }`,
                { lines: allUnits(lines) },
            )
        ).addFulfillmentToOrder.id as string;

    const moveFulfillment = async (id: string, state: string) =>
        (
            await admin(
                `mutation ($id: ID!, $state: String!) {
                    transitionFulfillmentToState(id: $id, state: $state) {
                        ... on Fulfillment { state } ... on ErrorResult { message }
                    }
                }`,
                { id, state },
            )
        ).transitionFulfillmentToState;

    const cancel = async (input: any) =>
        (
            await admin(
                `mutation ($input: CancelOrderInput!) {
                    cancelOrder(input: $input) {
                        ... on Order { state } ... on ErrorResult { errorCode message }
                        ... on OrderStateTransitionError { transitionError }
                    }
                }`,
                { input },
            )
        ).cancelOrder;

    const refund = async (input: any) =>
        (
            await admin(
                `mutation ($input: RefundOrderInput!) {
                    refundOrder(input: $input) {
                        ... on Refund { id total state } ... on ErrorResult { errorCode message }
                        ... on RefundAmountError { maximumRefundable }
                    }
                }`,
                { input },
            )
        ).refundOrder;

    it('allocates each unit once', async () => {
        const before = await stock();
        await placeOrder({ own: 1, bob: 2, alice: 1 });
        expect(await stock()).toEqual({ ...before, allocated: before.allocated + 4 });
    });

    it('pays each seller Order in full, without a platform fee in the Order', async () => {
        const order = await placeOrder({ own: 1, bob: 2 });
        expect(order.bob.surcharges).toEqual([]);
        expect(order.bob.payments[0].amount).toBe(
            order.bobsLine.linePriceWithTax + order.bob.shippingWithTax,
        );
    });

    describe('shipping', () => {
        it('ships the lines of a Seller only on the seller Order', async () => {
            const order = await placeOrder({ own: 1, bob: 2 });
            await expect(fulfill([order.bobsLine])).rejects.toThrow(order.bob.code);
        });

        it('moves the aggregate Order when its seller Orders and its own lines are shipped', async () => {
            const order = await placeOrder({ own: 1, bob: 2, alice: 1 });
            const state = async () => (await loadOrder(order.id)).state;

            // Bob can't read the aggregate Order
            await adminClient.asUserWithCredentials('bob@example.com', 'test');
            const bobs = await fulfill(order.bob.lines);
            expect(await moveFulfillment(bobs, 'Shipped')).toEqual({ state: 'Shipped' });
            await adminClient.asSuperAdmin();
            expect(await state()).toBe('PartiallyShipped');

            const alices = await fulfill(order.alice.lines);
            await moveFulfillment(alices, 'Shipped');
            expect(await state()).toBe('PartiallyShipped');

            const { transitionOrderToState } = await admin(
                `mutation ($id: ID!) {
                    transitionOrderToState(id: $id, state: "Shipped") {
                        ... on Order { state } ... on OrderStateTransitionError { transitionError }
                    }
                }`,
                { id: order.id },
            );
            expect(transitionOrderToState.transitionError).toContain('seller');

            const own = await fulfill([order.own]);
            await moveFulfillment(own, 'Shipped');
            expect(await state()).toBe('Shipped');

            await moveFulfillment(bobs, 'Delivered');
            expect(await state()).toBe('PartiallyDelivered');
            await moveFulfillment(own, 'Delivered');
            await moveFulfillment(alices, 'Delivered');
            expect(await state()).toBe('Delivered');
        });

        it('does not wait for a cancelled seller Order', async () => {
            const order = await placeOrder({ bob: 1, alice: 1 });
            await moveFulfillment(await fulfill(order.bob.lines), 'Shipped');
            await cancel({ orderId: order.alice.id });
            expect((await loadOrder(order.id)).state).toBe('Shipped');
        });
    });

    describe('cancelling', () => {
        it('cancels the seller Orders with the aggregate Order, and releases each unit once', async () => {
            const before = await stock();
            const order = await placeOrder({ own: 1, bob: 2, alice: 1 });
            expect(await cancel({ orderId: order.id, cancelShipping: true })).toEqual({ state: 'Cancelled' });
            const after = await loadOrder(order.id);
            expect([after.bob.state, after.alice.state]).toEqual(['Cancelled', 'Cancelled']);
            expect([after.totalWithTax, after.bob.totalWithTax]).toEqual([0, 0]);
            expect(await stock()).toEqual(before);
        });

        it('refuses to cancel an aggregate Order of which a seller Order is shipped', async () => {
            const order = await placeOrder({ own: 1, bob: 1, alice: 1 });
            await moveFulfillment(await fulfill(order.bob.lines), 'Shipped');
            const result = await cancel({ orderId: order.id });
            expect(result.transitionError ?? result.message).toContain(order.bob.code);
            const after = await loadOrder(order.id);
            expect([after.state, after.alice.state, after.own.quantity]).toEqual([
                'PartiallyShipped',
                'PaymentSettled',
                1,
            ]);
        });

        it('shows on the aggregate Order what a Seller cancels', async () => {
            const before = await stock();
            const order = await placeOrder({ own: 1, bob: 2 });
            await adminClient.asUserWithCredentials('bob@example.com', 'test');
            const lines = [{ orderLineId: order.bob.lines[0].id, quantity: 1 }];
            expect(await cancel({ orderId: order.bob.id, lines })).toEqual({ state: 'PaymentSettled' });
            await adminClient.asSuperAdmin();
            const partly = await loadOrder(order.id);
            expect(partly.bobsLine.quantity).toBe(1);
            expect(partly.totalWithTax).toBe(order.totalWithTax - order.bobsLine.linePriceWithTax / 2);
            expect((await stock()).allocated).toBe(before.allocated + 2);

            await cancel({ orderId: order.bob.id, cancelShipping: true });
            const fully = await loadOrder(order.id);
            expect([fully.state, fully.bobsLine.quantity]).toEqual(['PaymentSettled', 0]);
            expect(fully.totalWithTax).toBe(order.totalWithTax - order.bob.totalWithTax);
        });

        it('cancels the aggregate Order when its last item is cancelled', async () => {
            const order = await placeOrder({ bob: 1, alice: 1 });
            await cancel({ orderId: order.bob.id });
            expect((await loadOrder(order.id)).state).toBe('PaymentSettled');
            await cancel({ orderId: order.alice.id });
            expect((await loadOrder(order.id)).state).toBe('Cancelled');
        });

        it('leaves the shipping of a Seller when the lines of the shop are cancelled', async () => {
            const order = await placeOrder({ own: 1, bob: 2 });
            const lines = allUnits([order.own]);
            await cancel({ orderId: order.id, lines, cancelShipping: true });
            const after = await loadOrder(order.id);
            expect(after.shippingWithTax).toBe(order.bob.shippingWithTax);
            expect(after.totalWithTax).toBe(order.bob.totalWithTax);
        });

        it('does not cancel or change a part of a seller Order on the aggregate Order', async () => {
            const order = await placeOrder({ own: 2, bob: 2 });
            await expect(
                cancel({ orderId: order.id, lines: [{ orderLineId: order.bobsLine.id, quantity: 1 }] }),
            ).rejects.toThrow(order.bob.code);
            expect(
                await cancel({ orderId: order.id, lines: [{ orderLineId: order.own.id, quantity: 1 }] }),
            ).toEqual({ state: 'PaymentSettled' });

            await admin(
                `mutation ($id: ID!) { transitionOrderToState(id: $id, state: "Modifying") { __typename } }`,
                { id: order.id },
            );
            await expect(
                admin(`mutation ($input: ModifyOrderInput!) { modifyOrder(input: $input) { __typename } }`, {
                    input: {
                        orderId: order.id,
                        dryRun: true,
                        adjustOrderLines: [{ orderLineId: order.bobsLine.id, quantity: 5 }],
                    },
                }),
            ).rejects.toThrow(order.bob.code);
        });
    });

    describe('refunds', () => {
        it('records a refund of a seller Order on the payment of the customer', async () => {
            const order = await placeOrder({ own: 1, bob: 2 });
            const [payment] = order.bob.payments;
            await adminClient.asUserWithCredentials('bob@example.com', 'test');
            const result = await refund({
                paymentId: payment.id,
                amount: payment.amount,
                lines: allUnits(order.bob.lines),
            });
            expect(result).toMatchObject({ total: payment.amount, state: 'Settled' });
            await adminClient.asSuperAdmin();

            const after = await loadOrder(order.id);
            expect(after.payments[0].refunds).toMatchObject([
                {
                    total: payment.amount,
                    state: 'Settled',
                    transactionId: after.bob.payments[0].refunds[0].transactionId,
                    lines: [{ orderLineId: order.bobsLine.id, quantity: 2 }],
                },
            ]);
            // Only the money of the shop's own line is left
            const left = order.totalWithTax - payment.amount;
            expect(await refund({ paymentId: order.payments[0].id, amount: left + 1 })).toMatchObject({
                errorCode: 'REFUND_AMOUNT_ERROR',
                maximumRefundable: left,
            });
            expect(await refund({ paymentId: order.payments[0].id, amount: left })).toMatchObject({
                total: left,
            });
        });

        // As in v3, which has no link between the lines of the Orders
        it('follows the seller Order of an Order which was split before the lines were linked', async () => {
            const order = await placeOrder({ own: 1, bob: 2, alice: 1 });
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(OrderLine)
                .createQueryBuilder()
                .update()
                .set({ aggregateLineId: null })
                .execute();
            const [line] = order.bob.lines;
            const lines = [{ orderLineId: line.id, quantity: 1 }];
            await cancel({ orderId: order.bob.id, lines });
            await refund({ paymentId: order.bob.payments[0].id, amount: line.linePriceWithTax / 2, lines });

            const after = await loadOrder(order.id);
            expect([after.own, after.bobsLine, after.alice.lines[0]].map(l => l.quantity)).toEqual([1, 1, 1]);
            expect(after.payments[0].refunds.map((r: any) => r.lines)).toEqual([
                [{ orderLineId: order.bobsLine.id, quantity: 1 }],
            ]);
        });

        it('does not refund more on a seller Order than is left of the payment of the customer', async () => {
            const order = await placeOrder({ own: 1, bob: 2 });
            await refund({ paymentId: order.payments[0].id, amount: order.totalWithTax });
            const [payment] = order.bob.payments;
            expect(await refund({ paymentId: payment.id, amount: payment.amount })).toMatchObject({
                errorCode: 'REFUND_AMOUNT_ERROR',
                maximumRefundable: 0,
            });
        });

        it('refunds the lines of a Seller only on the seller Order', async () => {
            const order = await placeOrder({ own: 1, bob: 1 });
            const paymentId = order.payments[0].id;
            const refundLine = (line: any) =>
                refund({ paymentId, amount: line.linePriceWithTax, lines: allUnits([line]) });
            await expect(refundLine(order.bobsLine)).rejects.toThrow(order.bob.code);
            expect(await refundLine(order.own)).toMatchObject({ total: order.own.linePriceWithTax });
        });
    });

    describe('the offers of a Seller', () => {
        const LISTINGS = `{ listings { items {
            id sellerId productVariant { id } stockLevels { stockOnHand stockLocationId }
        } } }`;
        const SET_STOCK = `mutation ($input: SetListingStockInput!) {
            setListingStock(input: $input) { id stockLevels { stockOnHand } }
        }`;
        const asBob = () => adminClient.asUserWithCredentials('bob@example.com', 'test');

        it('sets the stock of its offer of a variant of the shop', async () => {
            const { listings: all } = await admin(LISTINGS);
            const alices = all.items.find((listing: any) => listing.sellerId === aliceId);
            const shopStock = async () =>
                (await admin(`{ productVariant(id: "T_1") { stockLevels { stockOnHand stockLocationId } } }`))
                    .productVariant.stockLevels;
            const before = await shopStock();

            await asBob();
            const { listings } = await admin(LISTINGS);
            expect(listings.items.map((listing: any) => listing.sellerId)).toEqual([bobId]);
            const [offer] = listings.items;
            const { setListingStock } = await admin(SET_STOCK, { input: { id: offer.id, stockOnHand: 42 } });
            expect(setListingStock.stockLevels).toEqual([{ stockOnHand: 42 }]);

            await expect(admin(SET_STOCK, { input: { id: offer.id, stockOnHand: -1 } })).rejects.toThrow(
                'negative',
            );
            await expect(
                admin(SET_STOCK, {
                    input: {
                        id: offer.id,
                        stockOnHand: 1,
                        stockLocationId: alices.stockLevels[0].stockLocationId,
                    },
                }),
            ).rejects.toThrow('has no StockLocation');
            await expect(admin(SET_STOCK, { input: { id: alices.id, stockOnHand: 1 } })).rejects.toThrow(
                'No Listing with the id',
            );

            // Nothing else changed than the stock at Bob's location
            await adminClient.asSuperAdmin();
            const bobsLocation = offer.stockLevels[0].stockLocationId;
            expect(await shopStock()).toEqual(
                before.map((level: any) =>
                    level.stockLocationId === bobsLocation ? { ...level, stockOnHand: 42 } : level,
                ),
            );
            await admin(SET_STOCK, { input: { id: offer.id, stockOnHand: 100 } });
        });

        // The Seller sells the same stock in every Store
        it('does not let an Administrator of the Store set the stock', async () => {
            const { stores } = await admin(`{ stores { items { id } } }`);
            const { createRole } = await admin(
                `mutation ($input: CreateRoleInput!) { createRole(input: $input) { id } }`,
                {
                    input: {
                        code: 'store-stock',
                        description: 'store-stock',
                        permissions: ['ReadCatalog', 'UpdateListing', 'UpdateStockLocation'],
                    },
                },
            );
            await admin(
                `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
                {
                    input: {
                        firstName: 'Store',
                        lastName: 'Admin',
                        emailAddress: 'store@example.com',
                        password: 'test',
                        roleAssignments: [
                            { roleId: createRole.id, scope: { kind: 'STORE', storeId: stores.items[0].id } },
                        ],
                    },
                },
            );
            await adminClient.asUserWithCredentials('store@example.com', 'test');
            const { listings } = await admin(LISTINGS);
            const offer = listings.items.find((listing: any) => listing.sellerId === bobId);
            await expect(admin(SET_STOCK, { input: { id: offer.id, stockOnHand: 7 } })).rejects.toThrow(
                'not currently authorized',
            );
        });

        it('finds the variants and Stores which it can offer', async () => {
            const OFFERABLE = `query ($sellerId: ID) {
                offerableProductVariants(sellerId: $sellerId, options: { take: 3, filter: { name: { contains: "laptop" } } }) {
                    totalItems items { id name sku }
                }
            }`;
            await asBob();
            const { offerableProductVariants } = await admin(OFFERABLE);
            expect(offerableProductVariants.totalItems).toBe(4);
            expect(offerableProductVariants.items).toHaveLength(3);
            await expect(admin(OFFERABLE, { sellerId: aliceId })).rejects.toThrow('not currently authorized');
            const { listingStores } = await admin(`{ listingStores { id code } }`);
            expect(listingStores).toHaveLength(1);

            // The only Store need not be named
            const { createListing } = await admin(
                `mutation { createListing(input: { productVariantId: "T_2", sellerId: "${bobId}" }) { storeId sellerId } }`,
            );
            expect(createListing).toEqual({ storeId: listingStores[0].id, sellerId: bobId });
        });

        it('shows the Sellers with a Listing to an Administrator of the Store', async () => {
            const { listingStores } = await admin(`{ listingStores { id } }`);
            const { createRole } = await admin(
                `mutation ($input: CreateRoleInput!) { createRole(input: $input) { id } }`,
                { input: { code: 'seller-team', description: 'Seller team', permissions: ['ReadSeller'] } },
            );
            await admin(
                `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
                {
                    input: {
                        firstName: 'Seller',
                        lastName: 'Team',
                        emailAddress: 'team@example.com',
                        password: 'test',
                        roleAssignments: [
                            { roleId: createRole.id, scope: { kind: 'STORE', storeId: listingStores[0].id } },
                        ],
                    },
                },
            );
            await adminClient.asUserWithCredentials('team@example.com', 'test');
            const { sellers, seller } = await admin(
                `query ($id: ID!) { sellers { totalItems items { name } } seller(id: $id) { name } }`,
                { id: bobId },
            );
            expect(sellers.items.map((item: any) => item.name).sort()).toEqual(['Alice', 'Bob']);
            expect(sellers.totalItems).toBe(2);
            expect(seller.name).toBe('Bob');
        });
    });

    // Otherwise a cancellation of the whole order and one of a seller Order can deadlock
    it('locks the aggregate Order before a seller Order', async () => {
        const order = await placeOrder({ own: 1, bob: 2, alice: 1 });
        const lockRow = vi.spyOn(server.app.get(TransactionalConnection), 'lockRow');
        const lockedBy = async (change: () => Promise<unknown>) => {
            lockRow.mockClear();
            await change();
            const ids = lockRow.mock.calls.filter(call => call[1] === Order).map(call => `T_${call[2]}`);
            return [...new Set(ids)];
        };
        const bobFirst = [order.id, order.bob.id];
        try {
            const [line] = allUnits(order.bob.lines);
            expect(
                await lockedBy(() =>
                    cancel({ orderId: order.bob.id, lines: [{ ...line, quantity: 1 }], reason: 'x' }),
                ),
            ).toEqual(bobFirst);
            let fulfillmentId = '';
            expect(
                await lockedBy(async () => {
                    fulfillmentId = await fulfill([{ id: line.orderLineId, quantity: 1 }]);
                }),
            ).toEqual(bobFirst);
            expect(await lockedBy(() => moveFulfillment(fulfillmentId, 'Shipped'))).toEqual(bobFirst);
            const [payment] = order.bob.payments;
            expect(await lockedBy(() => refund({ paymentId: payment.id, amount: 1 }))).toEqual(bobFirst);
            expect(await lockedBy(() => cancel({ orderId: order.alice.id, reason: 'x' }))).toEqual([
                order.id,
                order.alice.id,
            ]);
        } finally {
            lockRow.mockRestore();
        }
    });

    it('shows a customer one order with the parts of the Sellers', async () => {
        const order = await placeOrder({ own: 1, bob: 1, alice: 1 });
        await moveFulfillment(await fulfill(order.bob.lines), 'Shipped');
        const { activeCustomer, orderByCode } = await shop(
            `query ($code: String!) {
                activeCustomer { orders { items { ...Parts } } }
                orderByCode(code: $code) { ...Parts }
            }
            fragment Parts on Order {
                code
                sellerOrders { code state seller { name } lines { quantity } fulfillments { state } }
            }`,
            { code: order.code },
        );
        const { items } = activeCustomer.orders;
        const codes = items.map((item: any) => item.code);
        expect(codes).toContain(order.code);
        expect(codes).not.toContain(order.bob.code);
        const placed = items.find((item: any) => item.code === order.code);
        expect(orderByCode).toEqual(placed);
        expect(placed.sellerOrders).toEqual(
            ['Bob', 'Alice'].map(name => ({
                code: (name === 'Bob' ? order.bob : order.alice).code,
                state: name === 'Bob' ? 'Shipped' : 'PaymentSettled',
                seller: { name },
                lines: [{ quantity: 1 }],
                fulfillments: name === 'Bob' ? [{ state: 'Shipped' }] : [],
            })),
        );
    });
});
