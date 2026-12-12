/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ListingStatus, Permission } from '@vendure/common/lib/generated-types';
import {
    mergeConfig,
    PriceList,
    ShippingMethod,
    StockLocation,
    TransactionalConnection,
} from '@vendure/core';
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

import { getOrderWithSellerOrdersDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { FragmentOf } from './graphql/graphql-shop';
import { createAdministratorDocument, createRoleDocument } from './graphql/shared-definitions';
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
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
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
        const sellerId = Number(bob.id.replace('T_', ''));
        const owned = async (entity: typeof StockLocation | typeof PriceList | typeof ShippingMethod) =>
            (await connection.getRepository(entity).find({ where: { ownerSellerId: sellerId } })).length;
        expect(await owned(StockLocation)).toBe(1);
        expect(await owned(PriceList)).toBe(1);
        expect(await owned(ShippingMethod)).toBe(1);
        // A Seller's shipping method is in no Channel
        const method = await connection
            .getRepository(ShippingMethod)
            .findOneOrFail({ where: { ownerSellerId: sellerId }, relations: { channels: true } });
        expect(method.code).toBe('bobs-parts-shipping');
        expect(method.channels).toEqual([]);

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
            quantity: 1,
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
            [order?.storeId, order?.marketId, bobsParts.sellerId],
            [order?.storeId, order?.marketId, alicesWares.sellerId],
        ]);
        expect(order?.lines.map(l => l.sellerId)).toEqual([bobsParts.sellerId, alicesWares.sellerId]);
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
        expect(aggregate?.sellerOrders.length).toBe(2);
        const sellerOrderIds = aggregate!.sellerOrders.map(o => o.id);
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
