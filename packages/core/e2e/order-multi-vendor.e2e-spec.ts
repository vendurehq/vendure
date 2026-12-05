/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { ListingStatus } from '@vendure/common/lib/generated-types';
import { Channel, mergeConfig, TransactionalConnection } from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { getOrderWithSellerOrdersDocument } from './graphql/admin-definitions';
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
import { createListingDocument, setListingStatusDocument } from './utils/marketplace-fixture';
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

    let bobsPartsChannel: { id: string; token: string; variantIds: string[]; sellerId: string };
    let alicesWaresChannel: { id: string; token: string; variantIds: string[]; sellerId: string };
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
        expect(bobsPartsChannel.token).toBe('bobs-parts-token');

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
        expect(alicesWaresChannel.token).toBe('alices-wares-token');
    });

    it('assign products to sellers', async () => {
        const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
            input: {
                channelId: bobsPartsChannel.id,
                productIds: ['T_1'],
                priceFactor: 1,
            },
        });

        expect(assignProductsToChannel[0].channels.map(c => c.code).sort()).toEqual([
            '__default_channel__',
            'bobs-parts',
        ]);
        bobsPartsChannel.variantIds = assignProductsToChannel[0].variants.map(v => v.id);

        expect(bobsPartsChannel.variantIds).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);

        const { assignProductsToChannel: result2 } = await adminClient.query(assignProductToChannelDocument, {
            input: {
                channelId: alicesWaresChannel.id,
                productIds: ['T_11'],
                priceFactor: 1,
            },
        });
        expect(result2[0].channels.map(c => c.code).sort()).toEqual(['__default_channel__', 'alices-wares']);
        alicesWaresChannel.variantIds = result2[0].variants.map(v => v.id);

        expect(alicesWaresChannel.variantIds).toEqual(['T_22']);
    });

    it("lists the sellers' offers in the default Store", async () => {
        bobsPartsChannel.sellerId = await listSellerOffers(server, adminClient, {
            sellerChannelId: bobsPartsChannel.id,
            variantIds: bobsPartsChannel.variantIds,
        });
        alicesWaresChannel.sellerId = await listSellerOffers(server, adminClient, {
            sellerChannelId: alicesWaresChannel.id,
            variantIds: alicesWaresChannel.variantIds,
        });
        expect(bobsPartsChannel.sellerId).not.toBe(alicesWaresChannel.sellerId);
    });

    it('adds items and sets shipping methods', async () => {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: bobsPartsChannel.variantIds[0],
            quantity: 1,
            sellerId: bobsPartsChannel.sellerId,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: alicesWaresChannel.variantIds[0],
            quantity: 1,
            sellerId: alicesWaresChannel.sellerId,
        });

        await shopClient.query(setShippingAddressDocument, {
            input: {
                streetLine1: '12 the street',
                postalCode: '123456',
                countryCode: 'US',
            },
        });

        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);

        // The Store's own methods ship only the shop's lines, and the Order has none. The plugin's
        // methods are available to Sellers.
        expect(eligibleShippingMethods.map(m => m.code).sort()).toEqual([
            'alices-wares-shipping',
            'bobs-parts-shipping',
        ]);

        const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
            id: [
                eligibleShippingMethods.find(m => m.code === 'bobs-parts-shipping')!.id,
                eligibleShippingMethods.find(m => m.code === 'alices-wares-shipping')!.id,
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
            [order?.storeId, order?.marketId, bobsPartsChannel.sellerId],
            [order?.storeId, order?.marketId, alicesWaresChannel.sellerId],
        ]);
        expect(order?.lines.map(l => l.sellerId)).toEqual([
            bobsPartsChannel.sellerId,
            alicesWaresChannel.sellerId,
        ]);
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

    // The plugin prices a Seller's offer when a Store approves its Listing, so that the dev server
    // needs no manual price list setup
    it("prices a new Seller's approved offer at the shop's price", async () => {
        const { registerNewSeller } = await shopClient.query(registerSellerDocument, {
            input: sellerInput({
                shopName: "Carol's Crafts",
                seller: {
                    firstName: 'Carol',
                    lastName: 'Crafter',
                    emailAddress: 'carol@carols-crafts.com',
                    password: 'test',
                },
            }),
        });
        const channelId = Number((registerNewSeller as { id: string }).id.replace('T_', ''));
        const channel = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Channel)
            .findOneOrFail({ where: { id: channelId } });
        const sellerId = `T_${String(channel.sellerId)}`;
        const variantId = 'T_3';
        const { createListing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: variantId, storeId: 'T_1', sellerId },
        });
        await adminClient.query(setListingStatusDocument, {
            id: createListing.id,
            status: ListingStatus.APPROVED,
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
