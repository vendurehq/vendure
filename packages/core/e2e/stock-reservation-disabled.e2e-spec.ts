/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { GlobalFlag } from '@vendure/common/lib/generated-types';
import { mergeConfig, NoStockReservationStrategy } from '@vendure/core';
import { createTestEnvironment, SimpleGraphQLClient } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as graphqlAdmin } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import { updateProductVariantsDocument } from './graphql/shared-definitions';
import { removeAllOrderLinesDocument, transitionToStateDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

const addItemDocument = graphqlShop(`
    mutation NoReservationAddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                id
                lines {
                    id
                    quantity
                    stockReservationExpiresAt
                    stockReservedQuantity
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const variantDocument = graphqlAdmin(`
    query NoReservationVariant($id: ID!) {
        productVariant(id: $id) {
            id
            stockAllocated
            stockReserved
            stockReservations {
                id
            }
        }
    }
`);

describe('Stock reservations with the NoStockReservationStrategy', () => {
    const testEnvConfig = mergeConfig(testConfig(), {
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod],
        },
        orderOptions: {
            stockReservationStrategy: new NoStockReservationStrategy(),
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
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function customerClient(emailAddress: string) {
        const client = new SimpleGraphQLClient(testEnvConfig, shopApiUrl);
        await client.asUserWithCredentials(emailAddress, 'test');
        await client.query(removeAllOrderLinesDocument);
        return client;
    }

    it('two carts both take the last unit, and the stock is checked at checkout as before', async () => {
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                {
                    id: 'T_1',
                    stockOnHand: 1,
                    trackInventory: GlobalFlag.TRUE,
                    useGlobalOutOfStockThreshold: false,
                    outOfStockThreshold: 0,
                },
            ],
        });
        const clientA = await customerClient('hayden.zieme12@hotmail.com');
        const clientB = await customerClient('trevor_donnelly96@hotmail.com');

        const { addItemToOrder: orderA } = await clientA.query(addItemDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });
        const { addItemToOrder: orderB } = await clientB.query(addItemDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });
        expect((orderA as any).lines[0].stockReservationExpiresAt).toBeNull();
        expect((orderA as any).lines[0].stockReservedQuantity).toBeNull();
        expect((orderB as any).lines[0].quantity).toBe(1);

        const variant = (await adminClient.query(variantDocument, { id: 'T_1' })).productVariant!;
        expect(variant.stockReserved).toBe(0);
        expect(variant.stockReservations).toEqual([]);

        // The first to check out and pay takes the unit; the second fails the checkout stock check
        await proceedToArrangingPayment(clientA);
        await addPaymentToOrder(clientA, testSuccessfulPaymentMethod);
        expect(await proceedToArrangingPayment(clientB)).toBeUndefined();
        const { transitionOrderToState } = await clientB.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        // The line has no saleable stock left, so the line check refuses the checkout
        expect((transitionOrderToState as any).errorCode).toBe('ORDER_LINES_NOT_PURCHASABLE_ERROR');
        expect((transitionOrderToState as any).lines[0].reason).toBe('OUT_OF_STOCK');
        expect((await adminClient.query(variantDocument, { id: 'T_1' })).productVariant!.stockAllocated).toBe(
            1,
        );
    });
});
