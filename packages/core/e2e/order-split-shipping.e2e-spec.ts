/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { Allocation, mergeConfig, TransactionalConnection } from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql } from './graphql/graphql-admin';
import { FragmentOf } from './graphql/graphql-shop';
import { createPromotionIdNameDocument } from './graphql/shared-definitions';
import {
    activeOrderCustomerDocument,
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    testOrderFragment,
    testOrderWithPaymentsFragment,
    transitionToStateDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { createSellerDocument } from './utils/marketplace-fixture';
import { listSellerOffers } from './utils/seller-offers';
const GET_SHIPPING_METHODS = graphql(`
    query {
        shippingMethods {
            items {
                id
                code
            }
        }
    }
`);

const MAKE_AVAILABLE_TO_SELLERS = graphql(`
    mutation ($id: ID!) {
        updateShippingMethod(input: { id: $id, availableToSellers: true, translations: [] }) {
            id
            availableToSellers
        }
    }
`);

const GET_SELLER_ORDER_SHIPPING = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            storeId
            sellerOrders {
                id
                storeId
                shippingWithTax
                shippingLines {
                    priceWithTax
                    shippingMethod {
                        code
                    }
                }
            }
        }
    }
`;

// https://github.com/vendurehq/vendure/issues/4117
// A ShippingMethod which exists only in the default Store must not be dropped from the seller
// Order. The DefaultOrderSellerStrategy splits the Order by the Seller of its lines, and the seller
// Order is priced in the Store of the aggregate Order, which resolves the ShippingMethod.
describe('Order splitting with a default-Store-only ShippingMethod', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: {
                paymentMethodHandlers: [testSuccessfulPaymentMethod],
            },
        }),
    );

    let otherStoreId: string;
    let sellerId: string;
    let sellerVariantId: string;
    let shippingMethodCode: string;
    let orderId: string;
    let aggregateShippingWithTax: number;
    let secondOrderId: string;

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
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('sets up a Seller with a product', async () => {
        const { createSeller } = await adminClient.query(createSellerDocument, {
            input: { name: 'Split seller' },
        });
        const { storeId, token: otherStoreToken } = await createStore(adminClient, {
            code: 'other-store',
            token: 'other-store-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        otherStoreId = storeId;

        sellerVariantId = 'T_1';
        sellerId = await listSellerOffers(server, adminClient, {
            seller: { sellerId: createSeller.id },
            variantIds: [sellerVariantId],
        });

        // Guard against a false pass: the ShippingMethods from the seed data must exist in the
        // default Store and NOT in another Store, which is the whole point of this spec.
        const inDefault = await adminClient.query(GET_SHIPPING_METHODS);
        expect(inDefault.shippingMethods.items.length).toBeGreaterThan(0);
        shippingMethodCode = inDefault.shippingMethods.items[0].code;
        // A Store's ShippingMethod ships the lines of Sellers only when it is available to them
        for (const { id } of inDefault.shippingMethods.items) {
            const { updateShippingMethod } = await adminClient.query(MAKE_AVAILABLE_TO_SELLERS, { id });
            expect(updateShippingMethod.availableToSellers).toBe(true);
        }

        adminClient.setSalesChannelToken(otherStoreToken);
        const inOther = await adminClient.query(GET_SHIPPING_METHODS);
        expect(inOther.shippingMethods.items).toEqual([]);
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    });

    it('places an Order using a ShippingMethod which is only in the default Store', async () => {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: sellerVariantId,
            quantity: 1,
            sellerId,
        });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '12 the street', postalCode: '123456', countryCode: 'US' },
        });

        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
        orderResultGuard.assertSuccess(setOrderShippingMethod);
        expect(setOrderShippingMethod.shippingWithTax).toBeGreaterThan(0);
        aggregateShippingWithTax = setOrderShippingMethod.shippingWithTax;

        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        orderResultGuard.assertSuccess(transitionOrderToState!);

        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
        });
        orderResultGuard.assertSuccess(addPaymentToOrder);
        orderId = addPaymentToOrder.id;
    });

    // The seller Order is created as paid, so it has no transition that allocates its stock
    it('allocates the stock of the seller Order once', async () => {
        const allocations = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Allocation)
            .find({ relations: { orderLine: { order: true } } });
        const { order } = await adminClient.query(GET_SELLER_ORDER_SHIPPING, { id: orderId });
        expect(allocations.map(({ quantity, orderLine }) => [quantity, `T_${orderLine.order.id}`])).toEqual([
            [1, order.sellerOrders[0].id],
        ]);
    });

    it('the seller Order keeps its ShippingLine', async () => {
        const { order } = await adminClient.query(GET_SELLER_ORDER_SHIPPING, { id: orderId });
        expect(order.sellerOrders.length).toBe(1);
        const sellerOrder = order.sellerOrders[0];
        // The seller Order is in the Store of the aggregate Order, not in another Store
        expect(sellerOrder.storeId).toBe(order.storeId);
        expect(sellerOrder.storeId).not.toBe(otherStoreId);
        expect(sellerOrder.shippingLines.length).toBe(1);
        expect(sellerOrder.shippingLines[0].shippingMethod.code).toBe(shippingMethodCode);
        // The ShippingLine carries over at exactly the price calculated on the aggregate Order.
        expect(sellerOrder.shippingWithTax).toBe(aggregateShippingWithTax);
        expect(sellerOrder.shippingLines[0].priceWithTax).toBe(aggregateShippingWithTax);
    });

    // The seller Order belongs to the Store of the aggregate Order, so a shipping Promotion of that
    // Store discounts its shipping as it does the aggregate's.
    it("a shipping Promotion of the aggregate's Store discounts the seller Order too", async () => {
        const { createPromotion } = await adminClient.query(createPromotionIdNameDocument, {
            input: {
                enabled: true,
                conditions: [
                    {
                        code: 'minimum_order_amount',
                        arguments: [
                            { name: 'amount', value: '1' },
                            { name: 'taxInclusive', value: 'true' },
                        ],
                    },
                ],
                actions: [{ code: 'free_shipping', arguments: [] }],
                translations: [{ languageCode: 'en', name: 'default store free shipping' }],
            },
        });
        // The typed document unions the error results, so view the result as an error and a Promotion.
        const result = createPromotion as { errorCode?: string; message?: string; name?: string };
        expect(result.errorCode, result.message).toBeUndefined();
        expect(result.name).toBe('default store free shipping');

        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: sellerVariantId,
            quantity: 1,
            sellerId,
        });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '12 the street', postalCode: '123456', countryCode: 'US' },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
        orderResultGuard.assertSuccess(setOrderShippingMethod);
        // Guard against a false pass: the Promotion must actually be discounting the aggregate
        // Order's shipping, otherwise the seller Order assertion below proves nothing.
        expect(setOrderShippingMethod.shippingWithTax).toBe(0);

        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        orderResultGuard.assertSuccess(transitionOrderToState!);
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
        });
        orderResultGuard.assertSuccess(addPaymentToOrder);
        secondOrderId = addPaymentToOrder.id;

        const { order } = await adminClient.query(GET_SELLER_ORDER_SHIPPING, { id: secondOrderId });
        const sellerOrder = order.sellerOrders[0];
        expect(sellerOrder.shippingLines.length).toBe(1);
        expect(aggregateShippingWithTax).toBeGreaterThan(0);
        expect(sellerOrder.shippingWithTax).toBe(0);
    });
});
