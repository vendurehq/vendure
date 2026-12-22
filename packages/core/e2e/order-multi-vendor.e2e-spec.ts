/* eslint-disable @typescript-eslint/no-non-null-assertion */
// AggregateError is part of ES2021, which the compiler libs of the package do not include
/// <reference lib="es2021.promise" />

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    ErrorCode,
    ListingStatus,
    OrderType,
    Permission,
} from '@vendure/common/lib/generated-types';
import {
    Injector,
    Logger,
    manualFulfillmentHandler,
    mergeConfig,
    Order,
    OrderService,
    OrderState,
    OrderStateTransitionError,
    PaymentMethod,
    PriceList,
    RequestContext,
    RequestContextService,
    ShippingMethod,
    StockLevelService,
    StockLocation,
    StockLocationService,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createMarket,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import { multivendorOrderProcess } from 'dev-server/example-plugins/multivendor-plugin/config/mv-order-process';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { getOrderWithSellerOrdersDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { FragmentOf } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createFulfillmentDocument,
    createRoleDocument,
    transitFulfillmentDocument,
} from './graphql/shared-definitions';
import {
    activeOrderCustomerDocument,
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    registerSellerDocument,
    removeAllOrderLinesDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    testOrderFragment,
    testOrderWithPaymentsFragment,
    transitionToStateDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { setListingStatusDocument } from './utils/marketplace-fixture';
import { globalScope } from './utils/role-scope';
import { listSellerOffers } from './utils/seller-offers';

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomShippingMethodFields {
        minPrice: number;
        maxPrice: number;
    }
}

const GET_VARIANT_OFFERS = gql`
    query ($id: ID!) {
        productVariant(id: $id) {
            id
            price
            offers {
                sellerId
                price
            }
        }
    }
`;

const listingsDocument = graphql(`
    query MultivendorListings($options: ListingListOptions) {
        listings(options: $options) {
            items {
                id
                storeId
                status
                productVariant {
                    id
                }
            }
        }
    }
`);

const orderSellersDocument = graphql(`
    query MultivendorOrderSellers($id: ID!, $sellerId: String!) {
        order(id: $id) {
            seller {
                id
            }
            sellerOrders {
                seller {
                    id
                    name
                }
            }
        }
        orders(options: { filter: { sellerId: { eq: $sellerId } } }) {
            items {
                aggregateOrderId
                seller {
                    id
                    name
                }
            }
        }
    }
`);

const customerOrderTreeDocument = graphql(`
    query MultivendorCustomerOrderTree($email: String!) {
        customers(options: { filter: { emailAddress: { eq: $email } } }) {
            items {
                orders {
                    items {
                        id
                        aggregateOrder {
                            id
                        }
                        sellerOrders {
                            id
                        }
                    }
                }
            }
        }
    }
`);

// registerNewSeller comes from the multivendor plugin and is not part of the generated shop types.
const sellerInput = (input: object) => input as never;

describe('Multi-vendor orders', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [
                MultivendorPlugin.init({
                    platformFeePercent: 10,
                    platformFeeSKU: 'FEE',
                }),
            ],
        }),
    );

    const toNumericId = (id: string) => Number(id.replace('T_', ''));

    let bobsParts: { sellerId: string; variantIds: string[] };
    let alicesWares: { sellerId: string; variantIds: string[] };
    let orderId: string;

    type OrderSuccessResult =
        | FragmentOf<typeof updatedOrderFragment>
        | FragmentOf<typeof testOrderFragment>
        | FragmentOf<typeof testOrderWithPaymentsFragment>
        | FragmentOf<typeof activeOrderCustomerDocument>;
    const orderResultGuard: ErrorResultGuard<OrderSuccessResult> = createErrorResultGuard(
        input => !!input.lines,
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function registerSeller(shopName: string, firstName: string, productVariantIds?: string[]) {
        const { registerNewSeller } = await shopClient.query(registerSellerDocument, {
            input: sellerInput({
                shopName,
                seller: {
                    firstName,
                    lastName: 'Seller',
                    emailAddress: `${firstName.toLowerCase()}@example.com`,
                    password: 'test',
                },
                productVariantIds,
            }),
        });
        return registerNewSeller as { id: string; name: string };
    }

    it('registers each Seller with its own warehouse, base price list and shipping method', async () => {
        const bob = await registerSeller("Bob's Parts", 'Bob');
        const alice = await registerSeller("Alice's Wares", 'Alice');
        expect([bob.name, alice.name]).toEqual(["Bob's Parts", "Alice's Wares"]);

        const connection = server.app.get(TransactionalConnection).rawConnection;
        const sellerId = toNumericId(bob.id);
        const owned = async (entity: typeof StockLocation | typeof PriceList | typeof ShippingMethod) =>
            (await connection.getRepository(entity).find({ where: { ownerSellerId: sellerId } })).length;
        expect(await owned(StockLocation)).toBe(1);
        expect(await owned(PriceList)).toBe(1);
        expect(await owned(ShippingMethod)).toBe(1);
        const method = await connection
            .getRepository(ShippingMethod)
            .findOneOrFail({ where: { ownerSellerId: sellerId } });
        expect(method.code).toBe('bobs-parts-shipping');

        // The Sellers sell existing variants of the shop's catalog in the default Store
        bobsParts = { sellerId: bob.id, variantIds: ['T_1', 'T_2', 'T_3', 'T_4'] };
        alicesWares = { sellerId: alice.id, variantIds: ['T_22'] };
        for (const { sellerId: id, variantIds } of [bobsParts, alicesWares]) {
            await listSellerOffers(server, adminClient, { seller: { sellerId: id }, variantIds });
        }
    });

    it('adds items and sets shipping methods', async () => {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: bobsParts.variantIds[0],
            quantity: 2,
            sellerId: bobsParts.sellerId,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: alicesWares.variantIds[0],
            quantity: 1,
            sellerId: alicesWares.sellerId,
        });

        await shopClient.query(setShippingAddressDocument, {
            input: {
                streetLine1: '12 the street',
                postalCode: '123456',
                countryCode: 'US',
            },
        });

        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);

        // The Store's own methods ship only the shop's lines, and the Order has none. Each Seller's
        // own method ships the Seller's lines.
        expect(eligibleShippingMethods.map(m => m.code).sort()).toEqual([
            'alices-wares-shipping',
            'bobs-parts-shipping',
        ]);

        const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [
                { shippingMethodId: eligibleShippingMethods.find(m => m.code === 'bobs-parts-shipping')!.id },
                {
                    shippingMethodId: eligibleShippingMethods.find(m => m.code === 'alices-wares-shipping')!
                        .id,
                },
            ],
        });

        orderResultGuard.assertSuccess(setOrderShippingMethod);
        expect(setOrderShippingMethod.shippingLines.map(l => l.shippingMethod?.code).sort()).toEqual([
            'alices-wares-shipping',
            'bobs-parts-shipping',
        ]);
    });

    it('completing checkout splits order', async () => {
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });

        orderResultGuard.assertSuccess(transitionOrderToState!);

        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: {
                method: CONNECTED_PAYMENT_METHOD_CODE,
                metadata: {},
            },
        });
        orderResultGuard.assertSuccess(addPaymentToOrder);

        expect(addPaymentToOrder.state).toBe('PaymentSettled');

        const { order } = await adminClient.query(getOrderWithSellerOrdersDocument, {
            id: addPaymentToOrder.id,
        });
        orderId = order!.id;

        expect(order?.sellerOrders?.length).toBe(2);
    });

    it('each seller Order is in the Store and Market of the aggregate, with its Seller', async () => {
        const { order } = await adminClient.query(getOrderWithSellerOrdersDocument, {
            id: orderId,
        });

        expect(order?.sellerOrders?.map(o => [o.storeId, o.marketId, o.sellerId])).toEqual([
            [order?.storeId, order?.marketId, bobsParts.sellerId],
            [order?.storeId, order?.marketId, alicesWares.sellerId],
        ]);
        expect(order?.lines.map(l => l.sellerId)).toEqual([bobsParts.sellerId, alicesWares.sellerId]);
    });

    it('offers a seller Order the payment methods restricted to the Market and SalesChannel of its aggregate', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const aggregate = await connection
            .getRepository(Order)
            .findOneOrFail({ where: { id: toNumericId(orderId) }, relations: { sellerOrders: true } });
        const [sellerOrder] = aggregate.sellerOrders;
        expect(sellerOrder.marketId).toBe(aggregate.marketId);
        expect(sellerOrder.salesChannelId).toBe(aggregate.salesChannelId);
        const other = await createMarket(adminClient, {
            code: 'seller-order-other',
            currencyCode: CurrencyCode.USD,
            defaultTaxZoneId: 'T_1',
            defaultShippingZoneId: 'T_1',
        });

        const methods = connection.getRepository(PaymentMethod);
        const method = await methods.findOneOrFail({ where: { code: CONNECTED_PAYMENT_METHOD_CODE } });
        const ctx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN });
        const offeredCodes = async (marketId: string | number) => {
            await methods.save({
                id: method.id,
                markets: [{ id: marketId }],
                salesChannels: [{ id: aggregate.salesChannelId! }],
            });
            const quotes = await server.app.get(OrderService).getEligiblePaymentMethods(ctx, sellerOrder.id);
            return quotes.map(q => q.code);
        };
        try {
            expect(await offeredCodes(aggregate.marketId!)).toContain(CONNECTED_PAYMENT_METHOD_CODE);
            expect(await offeredCodes(toNumericId(other.id))).not.toContain(CONNECTED_PAYMENT_METHOD_CODE);
        } finally {
            await methods.save({ id: method.id, markets: [], salesChannels: [] });
        }
    });

    it('names the Seller of each seller Order, and of a seller Order in a list', async () => {
        const { order, orders } = await adminClient.query(orderSellersDocument, {
            id: orderId,
            sellerId: alicesWares.sellerId,
        });
        expect(order?.seller).toBeNull();
        expect(order?.sellerOrders?.map(o => o.seller)).toEqual([
            { id: bobsParts.sellerId, name: "Bob's Parts" },
            { id: alicesWares.sellerId, name: "Alice's Wares" },
        ]);
        expect(orders.items).toEqual([
            { aggregateOrderId: orderId, seller: { id: alicesWares.sellerId, name: "Alice's Wares" } },
        ]);
    });

    // v4 channels review #16: an administrator who reaches an Order without ReadOrder, here through
    // Customer.orders, cannot traverse from it to the aggregate and seller Orders
    it('needs ReadOrder to traverse to the aggregate and seller Orders', async () => {
        const customerOrders = async () => {
            const { customers } = await adminClient.query(customerOrderTreeDocument, {
                email: 'hayden.zieme12@hotmail.com',
            });
            return customers.items[0].orders.items;
        };
        const asSuperAdmin = await customerOrders();
        const aggregate = asSuperAdmin.find(o => o.id === orderId);
        expect(aggregate?.sellerOrders!.length).toBe(2);
        const sellerOrderIds = aggregate!.sellerOrders!.map(o => o.id);
        const sellerOrder = asSuperAdmin.find(o => sellerOrderIds.includes(o.id));
        expect(sellerOrder?.aggregateOrder?.id).toBe(orderId);

        const { createRole } = await adminClient.query(createRoleDocument, {
            input: { code: 'customer-reader', description: '', permissions: [Permission.ReadCustomer] },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Customer',
                lastName: 'Reader',
                emailAddress: 'customer-reader@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: globalScope }],
            },
        });
        await adminClient.asUserWithCredentials('customer-reader@test.com', 'test');
        try {
            const asCustomerReader = await customerOrders();
            expect(asCustomerReader.length).toBeGreaterThan(0);
            for (const order of asCustomerReader) {
                expect(order.aggregateOrder).toBeNull();
                expect(order.sellerOrders).toEqual([]);
            }
        } finally {
            await adminClient.asSuperAdmin();
        }
    });

    it('order lines get split', async () => {
        const { order } = await adminClient.query(getOrderWithSellerOrdersDocument, {
            id: orderId,
        });

        expect(order?.sellerOrders?.[0].lines.map(l => l.productVariant.name)).toEqual([
            'Laptop 13 inch 8GB',
        ]);
        expect(order?.sellerOrders?.[1].lines.map(l => l.productVariant.name)).toEqual(['Road Bike']);
    });

    it('shippingLines get split', async () => {
        const { order } = await adminClient.query(getOrderWithSellerOrdersDocument, {
            id: orderId,
        });

        expect(order?.sellerOrders?.[0]?.shippingLines.length).toBe(1);
        expect(order?.sellerOrders?.[1]?.shippingLines.length).toBe(1);
        expect(order?.sellerOrders?.[0]?.shippingLines[0].shippingMethod?.code).toBe('bobs-parts-shipping');
        expect(order?.sellerOrders?.[1]?.shippingLines[0].shippingMethod?.code).toBe('alices-wares-shipping');
    });

    it('transitions aggregate Order to PartiallyShipped, Shipped, PartiallyDelivered and Delivered as SellerOrders fulfill', async () => {
        const { order } = await adminClient.query(getOrderWithSellerOrdersDocument, {
            id: orderId,
        });
        expect(order?.state).toBe('PaymentSettled');
        const bobSellerOrder = order!.sellerOrders!.find(so => so.sellerId === bobsParts.sellerId)!;
        const aliceSellerOrder = order!.sellerOrders!.find(so => so.sellerId === alicesWares.sellerId)!;

        const fulfillmentGuard: ErrorResultGuard<{ id: string; state: string }> = createErrorResultGuard(
            input => !!input.id,
        );

        async function asSellerAdmin(emailAddress: string, sellerId: string) {
            await adminClient.asUserWithCredentials(emailAddress, 'test');
            adminClient.setSellerHeader(sellerId);
        }

        async function asSuperAdmin() {
            adminClient.setSellerHeader(undefined);
            await adminClient.asSuperAdmin();
        }

        async function fulfillAndShip(sellerOrder: typeof bobSellerOrder, quantity = 1, trackingSuffix = '') {
            const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: sellerOrder.lines.map(l => ({ orderLineId: l.id, quantity })),
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [
                            { name: 'method', value: 'Parcel' },
                            { name: 'trackingCode', value: `TRACK-${sellerOrder.id}${trackingSuffix}` },
                        ],
                    },
                },
            });
            fulfillmentGuard.assertSuccess(addFulfillmentToOrder);
            const fulfillmentId = addFulfillmentToOrder.id;
            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Shipped',
            });
            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Shipped');
            return fulfillmentId;
        }

        async function markDelivered(fulfillmentId: string) {
            const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
                id: fulfillmentId,
                state: 'Delivered',
            });
            fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
            expect(transitionFulfillmentToState.state).toBe('Delivered');
        }

        try {
            // Bob partially fulfills and ships 1 of 2 units as a Seller-scoped admin
            // -> Bob's SellerOrder becomes PartiallyShipped and Aggregate becomes PartiallyShipped
            await asSellerAdmin('bob@example.com', bobsParts.sellerId);
            const bobFirstFulfillmentId = await fulfillAndShip(bobSellerOrder, 1, '-1');

            await asSuperAdmin();
            const { order: afterPartialShip } = await adminClient.query(getOrderWithSellerOrdersDocument, {
                id: orderId,
            });
            expect(afterPartialShip?.state).toBe('PartiallyShipped');

            // Bob fulfills and ships the remaining unit -> Bob's SellerOrder becomes Shipped, Aggregate stays PartiallyShipped
            await asSellerAdmin('bob@example.com', bobsParts.sellerId);
            const bobSecondFulfillmentId = await fulfillAndShip(bobSellerOrder, 1, '-2');

            await asSuperAdmin();
            const { order: afterBobFullShip } = await adminClient.query(getOrderWithSellerOrdersDocument, {
                id: orderId,
            });
            expect(afterBobFullShip?.state).toBe('PartiallyShipped');

            // Alice fulfills and ships her SellerOrder as a Seller-scoped admin -> Aggregate becomes Shipped
            await asSellerAdmin('alice@example.com', alicesWares.sellerId);
            const aliceFulfillmentId = await fulfillAndShip(aliceSellerOrder, 1);

            await asSuperAdmin();
            const { order: afterAllShip } = await adminClient.query(getOrderWithSellerOrdersDocument, {
                id: orderId,
            });
            expect(afterAllShip?.state).toBe('Shipped');

            // Bob marks only his first Fulfillment Delivered -> Bob's SellerOrder becomes PartiallyDelivered
            // and Aggregate becomes PartiallyDelivered
            await asSellerAdmin('bob@example.com', bobsParts.sellerId);
            await markDelivered(bobFirstFulfillmentId);

            await asSuperAdmin();
            const { order: afterPartialDeliver } = await adminClient.query(getOrderWithSellerOrdersDocument, {
                id: orderId,
            });
            expect(afterPartialDeliver?.state).toBe('PartiallyDelivered');

            // Bob marks his second Fulfillment Delivered -> Bob's SellerOrder becomes Delivered, Aggregate stays PartiallyDelivered
            await asSellerAdmin('bob@example.com', bobsParts.sellerId);
            await markDelivered(bobSecondFulfillmentId);

            await asSuperAdmin();
            const { order: afterBobFullDeliver } = await adminClient.query(getOrderWithSellerOrdersDocument, {
                id: orderId,
            });
            expect(afterBobFullDeliver?.state).toBe('PartiallyDelivered');

            // Alice marks her Fulfillment Delivered as Seller admin -> Aggregate becomes Delivered
            await asSellerAdmin('alice@example.com', alicesWares.sellerId);
            await markDelivered(aliceFulfillmentId);

            await asSuperAdmin();
            const { order: afterAllDeliver } = await adminClient.query(getOrderWithSellerOrdersDocument, {
                id: orderId,
            });
            expect(afterAllDeliver?.state).toBe('Delivered');
        } finally {
            await asSuperAdmin();
        }
    });

    it('isolates Shop and Seller stock on ArrangingPayment for Seller-exclusive and mixed Shop/Seller orders', async () => {
        const ctx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN });
        const stockLevelService = server.app.get(StockLevelService);
        const stockLocationService = server.app.get(StockLocationService);
        const storeLocation = (await stockLocationService.defaultStockLocation(ctx))!;
        const bobSellerId = toNumericId(bobsParts.sellerId);
        const [bobLocationId] = await stockLocationService.getSellerStockLocationIds(ctx, bobSellerId);

        const sellerOnlyVariantId = bobsParts.variantIds[3];
        const mixedVariantId = bobsParts.variantIds[1];
        const sellerOnlyVariantNumericId = toNumericId(sellerOnlyVariantId);
        const mixedVariantNumericId = toNumericId(mixedVariantId);

        const originalStock = {
            sellerOnlyStore: (
                await stockLevelService.getStockLevel(ctx, sellerOnlyVariantNumericId, storeLocation.id)
            ).stockOnHand,
            sellerOnlyBob: (
                await stockLevelService.getStockLevel(ctx, sellerOnlyVariantNumericId, bobLocationId)
            ).stockOnHand,
            mixedStore: (await stockLevelService.getStockLevel(ctx, mixedVariantNumericId, storeLocation.id))
                .stockOnHand,
            mixedBob: (await stockLevelService.getStockLevel(ctx, mixedVariantNumericId, bobLocationId))
                .stockOnHand,
        };

        const restoreStockOnHand = async (
            variantNumericId: number,
            locationId: number | string,
            target: number,
        ) => {
            const current = (await stockLevelService.getStockLevel(ctx, variantNumericId, locationId))
                .stockOnHand;
            const delta = target - current;
            if (delta !== 0) {
                await stockLevelService.updateStockOnHandForLocation(
                    ctx,
                    variantNumericId,
                    locationId,
                    delta,
                );
            }
        };

        const setAbsoluteStockOnHand = async (
            variantNumericId: number,
            locationId: number | string,
            target: number,
        ) => {
            await restoreStockOnHand(variantNumericId, locationId, target);
            const updated = (await stockLevelService.getStockLevel(ctx, variantNumericId, locationId))
                .stockOnHand;
            expect(updated).toBe(target);
        };

        const cleanupErrors: unknown[] = [];
        try {
            // (a) Seller-exclusive stock: Store has 0 stock, Bob has 5
            await setAbsoluteStockOnHand(sellerOnlyVariantNumericId, storeLocation.id, 0);
            await setAbsoluteStockOnHand(sellerOnlyVariantNumericId, bobLocationId, 5);

            await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
            const { addItemToOrder: addedSellerOnly } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: sellerOnlyVariantId,
                quantity: 2,
                sellerId: bobsParts.sellerId,
            });
            orderResultGuard.assertSuccess(addedSellerOnly);

            await shopClient.query(setShippingAddressDocument, {
                input: {
                    streetLine1: '12 the street',
                    postalCode: '123456',
                    countryCode: 'US',
                },
            });
            const { eligibleShippingMethods: sellerOnlyMethods } = await shopClient.query(
                getEligibleShippingMethodsDocument,
            );
            const { setOrderShippingMethod: setSellerOnlyShipping } = await shopClient.query(
                setShippingMethodDocument,
                {
                    shippingMethods: [
                        {
                            shippingMethodId: sellerOnlyMethods.find(m => m.code === 'bobs-parts-shipping')!
                                .id,
                        },
                    ],
                },
            );
            orderResultGuard.assertSuccess(setSellerOnlyShipping);

            const { transitionOrderToState: sellerOnlyPayment } = await shopClient.query(
                transitionToStateDocument,
                { state: 'ArrangingPayment' },
            );
            orderResultGuard.assertSuccess(sellerOnlyPayment!);
            expect(sellerOnlyPayment.state).toBe('ArrangingPayment');

            // Transition back to AddingItems to test (b) mixed Shop + Seller lines of the same variant
            const { transitionOrderToState: backToCart } = await shopClient.query(transitionToStateDocument, {
                state: 'AddingItems',
            });
            orderResultGuard.assertSuccess(backToCart!);

            // Store has 3 stock, Bob has 4 stock (total 7 > either pool individually)
            await setAbsoluteStockOnHand(mixedVariantNumericId, storeLocation.id, 3);
            await setAbsoluteStockOnHand(mixedVariantNumericId, bobLocationId, 4);

            const { addItemToOrder: addedShopLine } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: mixedVariantId,
                quantity: 3,
            });
            orderResultGuard.assertSuccess(addedShopLine);

            const { addItemToOrder: addedBobLine } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: mixedVariantId,
                quantity: 4,
                sellerId: bobsParts.sellerId,
            });
            orderResultGuard.assertSuccess(addedBobLine);

            const { eligibleShippingMethods: mixedMethods } = await shopClient.query(
                getEligibleShippingMethodsDocument,
            );
            const shopMethod = mixedMethods.find(m => m.code === 'standard-shipping')!;
            const bobMethod = mixedMethods.find(m => m.code === 'bobs-parts-shipping')!;
            const { setOrderShippingMethod: setMixedShipping } = await shopClient.query(
                setShippingMethodDocument,
                {
                    shippingMethods: [
                        { shippingMethodId: shopMethod.id },
                        { shippingMethodId: bobMethod.id },
                    ],
                },
            );
            orderResultGuard.assertSuccess(setMixedShipping);

            const { transitionOrderToState: mixedPayment } = await shopClient.query(
                transitionToStateDocument,
                {
                    state: 'ArrangingPayment',
                },
            );
            orderResultGuard.assertSuccess(mixedPayment!);
            expect(mixedPayment.state).toBe('ArrangingPayment');
        } finally {
            const runCleanup = async (fn: () => Promise<unknown>) => {
                try {
                    await fn();
                } catch (err) {
                    cleanupErrors.push(err);
                }
            };
            await runCleanup(async () => {
                await shopClient.query(transitionToStateDocument, { state: 'AddingItems' });
                await shopClient.query(removeAllOrderLinesDocument);
            });
            await runCleanup(() =>
                restoreStockOnHand(
                    sellerOnlyVariantNumericId,
                    storeLocation.id,
                    originalStock.sellerOnlyStore,
                ),
            );
            await runCleanup(() =>
                restoreStockOnHand(sellerOnlyVariantNumericId, bobLocationId, originalStock.sellerOnlyBob),
            );
            await runCleanup(() =>
                restoreStockOnHand(mixedVariantNumericId, storeLocation.id, originalStock.mixedStore),
            );
            await runCleanup(() =>
                restoreStockOnHand(mixedVariantNumericId, bobLocationId, originalStock.mixedBob),
            );
        }
        if (cleanupErrors.length > 0) {
            throw new AggregateError(cleanupErrors, 'Cleanup failed after stock isolation test');
        }
    });

    // A Seller registers its offers as PENDING Listings, which an admin of the Store approves. The
    // plugin prices a Seller's offer when the Store approves its Listing, so that the dev server
    // needs no manual price list setup
    it("lists a new Seller's offers PENDING, and prices them at the shop's price once approved", async () => {
        const variantId = 'T_3';
        const carol = await registerSeller("Carol's Crafts", 'Carol', [variantId]);
        const sellerId = carol.id;
        const { listings } = await adminClient.query(listingsDocument, {
            options: { filter: { sellerId: { eq: sellerId } } },
        });
        expect(listings.items).toEqual([
            {
                id: expect.any(String),
                storeId: 'T_1',
                status: ListingStatus.PENDING,
                productVariant: { id: variantId },
            },
        ]);
        await adminClient.query(setListingStatusDocument, {
            id: listings.items[0].id,
            status: ListingStatus.LISTED,
        });

        // The price is copied once the approval's event is handled
        type Offers = {
            productVariant: {
                price: number;
                offers: Array<{ sellerId: string | null; price: number | null }>;
            };
        };
        let variant: Offers['productVariant'] | undefined;
        const deadline = Date.now() + 5000;
        do {
            ({ productVariant: variant } = await adminClient.query<Offers>(GET_VARIANT_OFFERS, {
                id: variantId,
            }));
            if (variant.offers.find(o => o.sellerId === sellerId)?.price != null) {
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        expect(variant?.offers.find(o => o.sellerId === sellerId)?.price).toBe(variant?.price);
    });
});

describe('mvOrderProcess onTransitionEnd', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function runOnTransitionEnd(options: {
        toState: OrderState;
        aggregateState: OrderState;
        otherSellerStates: OrderState[];
        transitionResult?: Order | OrderStateTransitionError;
    }) {
        const aggregateOrder = new Order({
            id: 100,
            type: OrderType.Aggregate,
            state: options.aggregateState,
            storeId: 1,
            marketId: 2,
        });
        const sellerOrder = new Order({
            id: 101,
            type: OrderType.Seller,
            state: options.toState,
            aggregateOrderId: aggregateOrder.id,
            storeId: 1,
            marketId: 2,
        });
        const otherSellerOrders = options.otherSellerStates.map(
            (state, index) =>
                new Order({
                    id: 102 + index,
                    type: OrderType.Seller,
                    state,
                    aggregateOrderId: aggregateOrder.id,
                    storeId: 1,
                }),
        );

        const sourceCtx = new RequestContext({
            apiType: 'admin',
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
            session: {
                id: 'sess-1',
                token: 'tok-1',
                expires: new Date(Date.now() + 60_000),
                cacheExpiry: Date.now() + 60_000,
            },
        });
        const storeCtx = RequestContext.empty();
        const marketCtx = RequestContext.empty();
        expect(storeCtx).not.toBe(marketCtx);

        const transitionToState = vi.fn(() => Promise.resolve(options.transitionResult ?? aggregateOrder));
        const requestContextService = {
            create: vi.fn(() => Promise.resolve(storeCtx)),
            forOrderMarket: vi.fn(() => Promise.resolve(marketCtx)),
        };
        const orderService = {
            getAggregateOrder: vi.fn(() => Promise.resolve(aggregateOrder)),
            getSellerOrders: vi.fn(() => Promise.resolve([sellerOrder, ...otherSellerOrders])),
            transitionToState,
        };
        const injector = {
            get: (token: unknown) => {
                if (token === OrderService) {
                    return orderService;
                }
                if (token === RequestContextService) {
                    return requestContextService;
                }
                return {};
            },
        } as unknown as Injector;

        await multivendorOrderProcess.init?.(injector);
        await multivendorOrderProcess.onTransitionEnd?.('PaymentSettled', options.toState, {
            ctx: sourceCtx,
            order: sellerOrder,
        });

        return {
            sourceCtx,
            storeCtx,
            marketCtx,
            sellerOrder,
            aggregateOrder,
            requestContextService,
            orderService,
            transitionToState,
        };
    }

    it.each<{
        label: string;
        toState: OrderState;
        otherSellerStates: OrderState[];
        aggregateState: OrderState;
        expectedTarget: OrderState;
    }>([
        {
            label: 'PartiallyShipped + PaymentSettled -> PartiallyShipped',
            toState: 'PartiallyShipped',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PaymentSettled',
            expectedTarget: 'PartiallyShipped',
        },
        {
            label: 'Shipped + PaymentSettled -> PartiallyShipped',
            toState: 'Shipped',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PaymentSettled',
            expectedTarget: 'PartiallyShipped',
        },
        {
            label: 'Shipped + Shipped -> Shipped',
            toState: 'Shipped',
            otherSellerStates: ['Shipped'],
            aggregateState: 'PartiallyShipped',
            expectedTarget: 'Shipped',
        },
        {
            label: 'PartiallyDelivered + Shipped -> PartiallyDelivered',
            toState: 'PartiallyDelivered',
            otherSellerStates: ['Shipped'],
            aggregateState: 'Shipped',
            expectedTarget: 'PartiallyDelivered',
        },
        {
            label: 'Delivered + Shipped -> PartiallyDelivered',
            toState: 'Delivered',
            otherSellerStates: ['Shipped'],
            aggregateState: 'Shipped',
            expectedTarget: 'PartiallyDelivered',
        },
        {
            label: 'Delivered + Delivered -> Delivered',
            toState: 'Delivered',
            otherSellerStates: ['Delivered'],
            aggregateState: 'PartiallyDelivered',
            expectedTarget: 'Delivered',
        },
    ])(
        'computes aggregate state and scopes contexts for $label',
        async ({ toState, otherSellerStates, aggregateState, expectedTarget }) => {
            const {
                sourceCtx,
                storeCtx,
                marketCtx,
                sellerOrder,
                aggregateOrder,
                requestContextService,
                orderService,
                transitionToState,
            } = await runOnTransitionEnd({
                toState,
                otherSellerStates,
                aggregateState,
            });

            expect(requestContextService.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    apiType: 'admin',
                    store: sellerOrder.storeId,
                    ctx: sourceCtx,
                    session: sourceCtx.session,
                }),
            );
            expect(orderService.getAggregateOrder).toHaveBeenCalledWith(storeCtx, sellerOrder);
            expect(requestContextService.forOrderMarket).toHaveBeenCalledWith(storeCtx, aggregateOrder);
            expect(orderService.getSellerOrders).toHaveBeenCalledWith(marketCtx, aggregateOrder);
            expect(transitionToState).toHaveBeenCalledTimes(1);
            expect(transitionToState).toHaveBeenCalledWith(marketCtx, aggregateOrder.id, expectedTarget);
        },
    );

    it('skips transitionToState when targetState equals aggregateOrder.state', async () => {
        const { transitionToState } = await runOnTransitionEnd({
            toState: 'Shipped',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PartiallyShipped',
        });

        expect(transitionToState).not.toHaveBeenCalled();
    });

    it('skips transitionToState for non-fulfillment SellerOrder transitions (e.g. Cancelled)', async () => {
        const { transitionToState } = await runOnTransitionEnd({
            toState: 'Cancelled',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PaymentSettled',
        });

        expect(transitionToState).not.toHaveBeenCalled();
    });

    it('logs via Logger.error and does not throw when transitionToState returns an ErrorResult', async () => {
        const errorSpy = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        const transitionError = new OrderStateTransitionError({
            transitionError: 'Cannot transition from Cancelled to Shipped',
            fromState: 'Cancelled',
            toState: 'Shipped',
        });
        expect(transitionError.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);

        await expect(
            runOnTransitionEnd({
                toState: 'Shipped',
                otherSellerStates: ['Shipped'],
                aggregateState: 'Cancelled',
                transitionResult: transitionError,
            }),
        ).resolves.toBeDefined();

        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining('Failed to transition aggregate Order 100 from "Cancelled" to "Shipped"'),
            'MultivendorOrderProcess',
        );
    });
});
