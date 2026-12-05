/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { mergeConfig } from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { FragmentOf } from './graphql/graphql-shop';
import { assignProductToChannelDocument } from './graphql/shared-definitions';
import {
    activeOrderCustomerDocument,
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    registerSellerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    testOrderFragment,
    testOrderWithPaymentsFragment,
    transitionToStateDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { listSellerOffers } from './utils/seller-offers';

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomShippingMethodFields {
        minPrice: number;
        maxPrice: number;
    }
}

const CREATE_PROMOTION = gql`
    mutation ($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            ... on Promotion {
                id
                name
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

const GET_SELLER_ORDER_IDS = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            sellerOrders {
                id
            }
        }
    }
`;

const GET_ORDER_TOTALS = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            subTotal
            subTotalWithTax
            shipping
            shippingWithTax
            total
            totalWithTax
            surcharges {
                price
                priceWithTax
            }
            shippingLines {
                priceWithTax
                discountedPriceWithTax
            }
            discounts {
                description
                amount
                amountWithTax
                funder {
                    kind
                    storeId
                    sellerId
                }
            }
            sellerOrders {
                id
            }
        }
    }
`;

const GET_CUSTOMER_EMAILS = gql`
    query {
        customers {
            items {
                emailAddress
            }
        }
    }
`;

type OrderTotals = {
    subTotal: number;
    subTotalWithTax: number;
    shipping: number;
    shippingWithTax: number;
    total: number;
    totalWithTax: number;
    surcharges: Array<{ price: number; priceWithTax: number }>;
    shippingLines: Array<{ priceWithTax: number; discountedPriceWithTax: number }>;
    discounts: Array<{
        description: string;
        amount: number;
        amountWithTax: number;
        funder: { kind: string; storeId: string | null; sellerId: string | null } | null;
    }>;
    sellerOrders: Array<{ id: string }>;
};

/** The totals of an Order without its Surcharges, which the multivendor plugin adds to seller Orders */
const withoutSurcharges = (order: OrderTotals) => ({
    subTotal: order.subTotal,
    subTotalWithTax: order.subTotalWithTax,
    shipping: order.shipping,
    shippingWithTax: order.shippingWithTax,
    total: order.total - order.surcharges.reduce((sum, s) => sum + s.price, 0),
    totalWithTax: order.totalWithTax - order.surcharges.reduce((sum, s) => sum + s.priceWithTax, 0),
});

const GET_ORDER_DISCOUNTS = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            sellerId
            lines {
                sellerId
                linePriceWithTax
                proratedLinePriceWithTax
                discounts {
                    description
                    amountWithTax
                    funder {
                        kind
                        sellerId
                    }
                }
            }
            discounts {
                description
                amount
                amountWithTax
            }
        }
    }
`;

type OrderDiscounts = {
    id: string;
    sellerId: string | null;
    lines: Array<{
        sellerId: string | null;
        linePriceWithTax: number;
        proratedLinePriceWithTax: number;
        discounts: Array<{
            description: string;
            amountWithTax: number;
            funder: { kind: string; sellerId: string | null } | null;
        }>;
    }>;
    discounts: Array<{ description: string; amount: number; amountWithTax: number }>;
};

// registerNewSeller comes from the multivendor plugin and is not part of the generated shop types.
const sellerInput = (input: object) => input as never;

describe('Multi-vendor order promotions', () => {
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

    let bobsSellerId: string;
    let alicesSellerId: string;
    let bobsPartsChannel: { id: string; token: string; variantIds: string[] };
    let alicesWaresChannel: { id: string; token: string; variantIds: string[] };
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
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('setup sellers', async () => {
        const result1 = await shopClient.query(registerSellerDocument, {
            input: sellerInput({
                shopName: "Bob's Parts",
                seller: {
                    firstName: 'Bob',
                    lastName: 'Dobalina',
                    emailAddress: 'bob@bobs-parts.com',
                    password: 'test',
                },
            }),
        });
        bobsPartsChannel = result1.registerNewSeller as typeof bobsPartsChannel;

        const result2 = await shopClient.query(registerSellerDocument, {
            input: sellerInput({
                shopName: "Alice's Wares",
                seller: {
                    firstName: 'Alice',
                    lastName: 'Smith',
                    emailAddress: 'alice@alices-wares.com',
                    password: 'test',
                },
            }),
        });
        alicesWaresChannel = result2.registerNewSeller as typeof alicesWaresChannel;
    });

    it('assign products to sellers', async () => {
        const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
            input: { channelId: bobsPartsChannel.id, productIds: ['T_1'], priceFactor: 1 },
        });
        bobsPartsChannel.variantIds = assignProductsToChannel[0].variants.map(v => v.id);

        const { assignProductsToChannel: result2 } = await adminClient.query(assignProductToChannelDocument, {
            input: { channelId: alicesWaresChannel.id, productIds: ['T_11'], priceFactor: 1 },
        });
        alicesWaresChannel.variantIds = result2[0].variants.map(v => v.id);
        bobsSellerId = await listSellerOffers(server, adminClient, {
            sellerChannelId: bobsPartsChannel.id,
            variantIds: bobsPartsChannel.variantIds,
        });
        alicesSellerId = await listSellerOffers(server, adminClient, {
            sellerChannelId: alicesWaresChannel.id,
            variantIds: alicesWaresChannel.variantIds,
        });
    });

    // A Seller's own Promotion, created by a global admin with the Seller as its owner
    it("creates a Promotion owned by Bob's Seller", async () => {
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: {
                owner: { kind: 'SELLER', sellerId: bobsSellerId },
                enabled: true,
                translations: [{ languageCode: 'en', name: 'bobs 10% off', description: '' }],
                conditions: [
                    {
                        code: 'minimum_order_amount',
                        arguments: [
                            { name: 'amount', value: '1' },
                            { name: 'taxInclusive', value: 'false' },
                        ],
                    },
                ],
                actions: [
                    {
                        code: 'order_percentage_discount',
                        arguments: [{ name: 'discount', value: '10' }],
                    },
                ],
            },
        });
        // Surface the actual error if an ErrorResult comes back, rather than an unhelpful
        // "expected undefined to be defined".
        expect(createPromotion.errorCode, createPromotion.message).toBeUndefined();
        expect(createPromotion.name).toBe('bobs 10% off');
    });

    it('adds items from both sellers and sets shipping methods', async () => {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: bobsPartsChannel.variantIds[0],
            quantity: 1,
            sellerId: bobsSellerId,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: alicesWaresChannel.variantIds[0],
            quantity: 1,
            sellerId: alicesSellerId,
        });

        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '12 the street', postalCode: '123456', countryCode: 'US' },
        });

        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
            id: [
                eligibleShippingMethods.find(m => m.code === 'bobs-parts-shipping')!.id,
                eligibleShippingMethods.find(m => m.code === 'alices-wares-shipping')!.id,
            ],
        });
        orderResultGuard.assertSuccess(setOrderShippingMethod);
    });

    it('completing checkout splits the order', async () => {
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        orderResultGuard.assertSuccess(transitionOrderToState!);

        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: CONNECTED_PAYMENT_METHOD_CODE, metadata: {} },
        });
        orderResultGuard.assertSuccess(addPaymentToOrder);
        orderId = addPaymentToOrder.id;
    });

    // https://github.com/vendurehq/vendure/issues/4117
    // A Seller's own Promotion is applied on the aggregate Order, so the customer sees it at
    // checkout. It tests and discounts only that Seller's lines, and the seller Order keeps it.
    it("discounts only Bob's line on the aggregate Order, funded by Bob", async () => {
        const { order } = await adminClient.query<{ order: OrderDiscounts }>(GET_ORDER_DISCOUNTS, {
            id: orderId,
        });
        const bobsLine = order.lines.find(l => l.sellerId === bobsSellerId)!;
        const alicesLine = order.lines.find(l => l.sellerId === alicesSellerId)!;
        expect(bobsLine.discounts).toEqual([
            {
                description: 'bobs 10% off',
                amountWithTax: expect.any(Number),
                funder: { kind: 'SELLER', sellerId: bobsSellerId },
            },
        ]);
        // 10% of Bob's line alone, within a cent of rounding
        expect(Math.abs(bobsLine.discounts[0].amountWithTax + bobsLine.linePriceWithTax / 10)).toBeLessThan(
            1,
        );
        expect(alicesLine.discounts).toEqual([]);
        expect(alicesLine.proratedLinePriceWithTax).toBe(alicesLine.linePriceWithTax);
    });

    it("keeps Bob's discount on Bob's seller Order only", async () => {
        const { order: aggregate } = await adminClient.query(GET_SELLER_ORDER_IDS, { id: orderId });
        const sellerOrders: OrderDiscounts[] = [];
        for (const sellerOrder of aggregate.sellerOrders) {
            const { order } = await adminClient.query<{ order: OrderDiscounts }>(GET_ORDER_DISCOUNTS, {
                id: sellerOrder.id,
            });
            sellerOrders.push(order);
        }
        expect(sellerOrders.length).toBe(2);

        const bobs = sellerOrders.find(o => o.sellerId === bobsSellerId)!;
        const alices = sellerOrders.find(o => o.sellerId === alicesSellerId)!;
        expect(bobs.discounts.map(d => d.description)).toEqual(['bobs 10% off']);
        expect(bobs.lines[0].discounts[0].funder).toEqual({ kind: 'SELLER', sellerId: bobsSellerId });
        expect(alices.discounts).toEqual([]);
    });

    // The seller Orders are shares of the aggregate Order: the Store's Promotions are not applied
    // to each of them again, so a fixed discount is given once and the totals add up.
    describe("the Store's Promotions on a split Order", () => {
        let splitOrderId: string;

        it('creates a fixed and a percentage order discount and free shipping in the Store', async () => {
            for (const [name, action] of [
                [
                    'store 5 off',
                    { code: 'order_fixed_discount', arguments: [{ name: 'discount', value: '500' }] },
                ],
                [
                    'store 10% off',
                    { code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] },
                ],
                ['store free shipping', { code: 'free_shipping', arguments: [] }],
            ] as const) {
                const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
                    input: {
                        enabled: true,
                        translations: [{ languageCode: 'en', name, description: '' }],
                        conditions: [
                            {
                                code: 'minimum_order_amount',
                                arguments: [
                                    { name: 'amount', value: '1' },
                                    { name: 'taxInclusive', value: 'false' },
                                ],
                            },
                        ],
                        actions: [action],
                    },
                });
                expect(createPromotion.errorCode, createPromotion.message).toBeUndefined();
            }
        });

        it('places an Order with the lines of two Sellers', async () => {
            const { customers } = await adminClient.query(GET_CUSTOMER_EMAILS);
            await shopClient.asUserWithCredentials(customers.items[1].emailAddress, 'test');
            for (const [variantId, sellerId] of [
                [bobsPartsChannel.variantIds[0], bobsSellerId],
                [alicesWaresChannel.variantIds[0], alicesSellerId],
            ]) {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: variantId,
                    quantity: 2,
                    sellerId,
                });
            }
            await shopClient.query(setShippingAddressDocument, {
                input: { streetLine1: '12 the street', postalCode: '123456', countryCode: 'US' },
            });
            const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
            await shopClient.query(setShippingMethodDocument, {
                id: [
                    eligibleShippingMethods.find(m => m.code === 'bobs-parts-shipping')!.id,
                    eligibleShippingMethods.find(m => m.code === 'alices-wares-shipping')!.id,
                ],
            });
            const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
                state: 'ArrangingPayment',
            });
            orderResultGuard.assertSuccess(transitionOrderToState!);
            const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
                input: { method: CONNECTED_PAYMENT_METHOD_CODE, metadata: {} },
            });
            orderResultGuard.assertSuccess(addPaymentToOrder);
            splitOrderId = addPaymentToOrder.id;
        });

        it('the seller Orders add up to the aggregate Order, with each discount given once', async () => {
            const { order: aggregate } = await adminClient.query<{ order: OrderTotals }>(GET_ORDER_TOTALS, {
                id: splitOrderId,
            });
            const sellerOrders: OrderTotals[] = [];
            for (const { id } of aggregate.sellerOrders) {
                const { order } = await adminClient.query<{ order: OrderTotals }>(GET_ORDER_TOTALS, { id });
                sellerOrders.push(order);
            }
            expect(sellerOrders.length).toBe(2);

            const discountOf = (orders: OrderTotals[], description: string) =>
                orders
                    .flatMap(o => o.discounts)
                    .filter(d => d.description === description)
                    .reduce((sum, d) => sum + d.amountWithTax, 0);
            for (const description of ['store 5 off', 'store 10% off', 'store free shipping']) {
                const total = discountOf([aggregate], description);
                expect(total, description).toBeLessThan(0);
                expect(discountOf(sellerOrders, description), description).toBe(total);
            }
            // Each seller Order has its share of the Store's discounts, and Bob's also has Bob's own
            for (const sellerOrder of sellerOrders) {
                expect(
                    sellerOrder.discounts
                        .map(d => d.description)
                        .filter(d => d.startsWith('store'))
                        .sort((a, b) => a.localeCompare(b)),
                ).toEqual(['store 10% off', 'store 5 off', 'store free shipping']);
            }
            expect(discountOf(sellerOrders, 'bobs 10% off')).toBe(discountOf([aggregate], 'bobs 10% off'));
            // The Store funds its discounts on the Sellers' lines, and Bob his own
            const funders = Object.fromEntries(aggregate.discounts.map(d => [d.description, d.funder]));
            expect(funders).toEqual({
                'bobs 10% off': { kind: 'SELLER', storeId: null, sellerId: bobsSellerId },
                'store 5 off': { kind: 'STORE', storeId: 'T_1', sellerId: null },
                'store 10% off': { kind: 'STORE', storeId: 'T_1', sellerId: null },
                'store free shipping': { kind: 'STORE', storeId: 'T_1', sellerId: null },
            });
            // The shipping discounts of the seller Orders add up to the aggregate Order's
            const shippingDiscount = (orders: OrderTotals[]) =>
                orders
                    .flatMap(o => o.shippingLines)
                    .reduce((sum, l) => sum + l.discountedPriceWithTax - l.priceWithTax, 0);
            expect(shippingDiscount([aggregate])).toBeLessThan(0);
            expect(shippingDiscount(sellerOrders)).toBe(shippingDiscount([aggregate]));
            const sellerTotals = sellerOrders.map(withoutSurcharges);
            const aggregateTotals = withoutSurcharges(aggregate);
            for (const field of Object.keys(aggregateTotals) as Array<keyof typeof aggregateTotals>) {
                expect(
                    sellerTotals.reduce((sum, o) => sum + o[field], 0),
                    field,
                ).toBe(aggregateTotals[field]);
            }
        });
    });
});
