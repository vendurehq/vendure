/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    mergeConfig,
    type ProductVariant,
    type RequestContext,
    type VariantComponent,
    type VariantComponentStrategy,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { FragmentOf } from './graphql/graphql-shop';
import {
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    registerSellerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    testOrderWithPaymentsFragment,
    transitionToStateDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { listSellerOffers } from './utils/seller-offers';

// The database ids of the variants of e2e-products-kits.csv
const KIT = 'T_1';
const A = 'T_3';
const B = 'T_4';
const C = 'T_5';

/** KIT is A ×1, B ×2 and C ×1. */
class TestVariantComponentStrategy implements VariantComponentStrategy {
    getComponents(ctx: RequestContext, productVariant: ProductVariant): VariantComponent[] {
        if (String(productVariant.id) === '1') {
            return [
                { productVariantId: 3, quantity: 1 },
                { productVariantId: 4, quantity: 2 },
                { productVariantId: 5, quantity: 1 },
            ];
        }
        return [{ productVariantId: productVariant.id, quantity: 1 }];
    }
}

const getKitOrderWithSellerOrdersDocument = graphql(`
    query GetKitOrderWithSellerOrders($id: ID!) {
        order(id: $id) {
            id
            lineGroups {
                id
                name
                sku
                quantity
                sellerId
                unitPrice
                linePrice
                linePriceWithTax
                productVariant {
                    id
                }
                lines {
                    id
                }
            }
            lines {
                id
                quantity
                groupQuantity
                linePrice
                linePriceWithTax
                sellerId
                group {
                    id
                }
                productVariant {
                    id
                }
            }
            sellerOrders {
                id
                sellerId
                lineGroups {
                    id
                    name
                    sku
                    quantity
                    sellerId
                    unitPrice
                    linePrice
                    linePriceWithTax
                    productVariant {
                        id
                    }
                    lines {
                        id
                    }
                }
                lines {
                    id
                    quantity
                    groupQuantity
                    linePrice
                    linePriceWithTax
                    sellerId
                    group {
                        id
                    }
                    productVariant {
                        id
                    }
                }
            }
        }
    }
`);

const customersDocument = graphql(`
    query KitCustomers {
        customers(options: { take: 1 }) {
            items {
                emailAddress
            }
        }
    }
`);

// registerNewSeller comes from the multivendor plugin and is not part of the generated shop types.
const sellerInput = (input: object) => input as never;

describe('Kits in multi-vendor orders', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: {
                variantComponentStrategy: new TestVariantComponentStrategy(),
            },
            plugins: [
                MultivendorPlugin.init({
                    platformFeePercent: 10,
                    platformFeeSKU: 'FEE',
                }),
            ],
        }),
    );

    type OrderSuccessResult =
        | FragmentOf<typeof updatedOrderFragment>
        | FragmentOf<typeof testOrderWithPaymentsFragment>;
    const orderResultGuard: ErrorResultGuard<OrderSuccessResult> = createErrorResultGuard(
        input => !!input.lines,
    );

    let sellerId: string;
    let orderId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-kits.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('places an Order with a kit of a Seller', async () => {
        const { registerNewSeller } = await shopClient.query(registerSellerDocument, {
            input: sellerInput({
                shopName: "Bob's Kits",
                seller: {
                    firstName: 'Bob',
                    lastName: 'Seller',
                    emailAddress: 'bob@example.com',
                    password: 'test',
                },
            }),
        });
        sellerId = (registerNewSeller as { id: string }).id;
        await listSellerOffers(server, adminClient, {
            seller: { sellerId },
            variantIds: [KIT, A, B, C],
        });

        const { customers } = await adminClient.query(customersDocument);
        await shopClient.asUserWithCredentials(customers.items[0].emailAddress, 'test');
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: KIT,
            quantity: 2,
            sellerId,
        });
        orderResultGuard.assertSuccess(addItemToOrder);

        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '12 the street', postalCode: '123456', countryCode: 'US' },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [
                { shippingMethodId: eligibleShippingMethods.find(m => m.code === 'bobs-kits-shipping')!.id },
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
        expect(addPaymentToOrder.state).toBe('PaymentSettled');
        orderId = addPaymentToOrder.id;
    });

    it('gives the seller Order its own copy of the group, and keeps the group of the aggregate Order', async () => {
        const { order } = await adminClient.query(getKitOrderWithSellerOrdersDocument, { id: orderId });
        expect(order!.sellerOrders!.length).toBe(1);
        const sellerOrder = order!.sellerOrders![0];
        expect(sellerOrder.sellerId).toBe(sellerId);

        // The aggregate Order keeps its group and lines
        expect(order!.lineGroups.length).toBe(1);
        const group = order!.lineGroups[0];
        expect(group).toEqual(
            expect.objectContaining({
                name: 'Kit',
                sku: 'KIT1',
                quantity: 2,
                sellerId,
                unitPrice: 10000,
                linePrice: 20000,
                productVariant: { id: KIT },
            }),
        );
        expect(order!.lines.map(l => l.group?.id)).toEqual([group.id, group.id, group.id]);

        // The seller Order has a copy of the group, with the kit's name, SKU, quantity and price
        expect(sellerOrder.lineGroups.length).toBe(1);
        const groupCopy = sellerOrder.lineGroups[0];
        expect(groupCopy.id).not.toBe(group.id);
        expect(groupCopy).toEqual({
            ...group,
            id: groupCopy.id,
            lines: groupCopy.lines,
        });

        // The lines of the seller Order are in the copy, with the components of the kit
        expect(sellerOrder.lines.map(l => l.group?.id)).toEqual([groupCopy.id, groupCopy.id, groupCopy.id]);
        expect(groupCopy.lines.map(l => l.id).sort()).toEqual(sellerOrder.lines.map(l => l.id).sort());
        const componentsOf = (lines: typeof sellerOrder.lines) =>
            lines.map(l => [
                l.productVariant.id,
                l.quantity,
                l.groupQuantity,
                l.linePrice,
                l.linePriceWithTax,
                l.sellerId,
            ]);
        expect(componentsOf(sellerOrder.lines)).toEqual(componentsOf(order!.lines));
        expect(componentsOf(sellerOrder.lines)).toEqual([
            [A, 2, 1, 5000, 6000, sellerId],
            [B, 4, 2, 10000, 11000, sellerId],
            [C, 2, 1, 5000, 6000, sellerId],
        ]);
    });
});
