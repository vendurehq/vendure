/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { mergeConfig } from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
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

const GET_PROMOTION_LIST = gql`
    query {
        promotions {
            items {
                id
                name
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

const GET_ORDER_DISCOUNTS = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            channels {
                id
                code
            }
            lines {
                linePriceWithTax
                proratedLinePriceWithTax
            }
            discounts {
                description
                amount
                amountWithTax
            }
        }
    }
`;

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

    it("creates a Promotion in Bob's Channel only", async () => {
        adminClient.setChannelToken(bobsPartsChannel.token);
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: {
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

        // Assert the Promotion really is scoped to Bob's Channel, so that the assertion
        // at the end of this suite cannot pass for the wrong reason.
        const inBobs = await adminClient.query(GET_PROMOTION_LIST);
        expect(inBobs.promotions.items.map((p: { name: string }) => p.name)).toContain('bobs 10% off');

        adminClient.setChannelToken(alicesWaresChannel.token);
        const inAlices = await adminClient.query(GET_PROMOTION_LIST);
        expect(inAlices.promotions.items.map((p: { name: string }) => p.name)).not.toContain('bobs 10% off');

        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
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
    // A seller Order is priced in the Store of the aggregate Order, so the Promotion of Bob's own
    // Channel, which is not in that Store, discounts neither seller Order.
    // TODO(v4-channels P6-4): a Seller's own Promotion discounts that Seller's lines on the aggregate Order, and the seller Order keeps it.
    it("does not apply the Promotion of a seller's Channel to the seller Orders", async () => {
        const { order: aggregate } = await adminClient.query(GET_SELLER_ORDER_IDS, { id: orderId });
        const sellerOrders: Array<{
            channels: Array<{ code: string }>;
            lines: Array<{ linePriceWithTax: number; proratedLinePriceWithTax: number }>;
            discounts: Array<{ description: string; amount: number; amountWithTax: number }>;
        }> = [];
        for (const sellerOrder of aggregate.sellerOrders) {
            const { order } = await adminClient.query(GET_ORDER_DISCOUNTS, { id: sellerOrder.id });
            sellerOrders.push(order);
        }
        expect(sellerOrders.length).toBe(2);

        const bobs = sellerOrders.find(o => o.channels.some(c => c.code === 'bobs-parts'))!;
        const alices = sellerOrders.find(o => o.channels.some(c => c.code === 'alices-wares'))!;

        expect(bobs.discounts).toEqual([]);
        expect(alices.discounts).toEqual([]);
        const bobsLine = bobs.lines[0];
        expect(bobsLine.proratedLinePriceWithTax).toBe(bobsLine.linePriceWithTax);
    });
});
