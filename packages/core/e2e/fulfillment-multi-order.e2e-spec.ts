/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { manualFulfillmentHandler, mergeConfig } from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { fulfillmentFragment } from './graphql/fragments-admin';
import { FragmentOf } from './graphql/graphql-admin';
import {
    createFulfillmentDocument,
    getCustomerListDocument,
    getOrderDocument,
    transitFulfillmentDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

describe('Fulfillment spanning more than one order', () => {
    type FulfillmentFragment = FragmentOf<typeof fulfillmentFragment>;
    const fulfillmentGuard: ErrorResultGuard<FulfillmentFragment> = createErrorResultGuard(
        input => !!input.id,
    );

    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: {
                paymentMethodHandlers: [testSuccessfulPaymentMethod],
            },
        }),
    );

    let orderLineIdA: string;
    let orderLineIdB: string;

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
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();

        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { take: 2 },
        });

        const placeOrder = async (emailAddress: string, productVariantId: string) => {
            await shopClient.asUserWithCredentials(emailAddress, 'test');
            await shopClient.query(addItemToOrderDocument, { productVariantId, quantity: 1 });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);

            const { order: orderWithLines } = await adminClient.query(getOrderDocument, { id: order.id });

            return orderWithLines!.lines[0].id;
        };

        orderLineIdA = await placeOrder(customers.items[0].emailAddress, 'T_1');
        orderLineIdB = await placeOrder(customers.items[1].emailAddress, 'T_2');
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('transitions a fulfillment whose lines come from two orders', async () => {
        const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
            input: {
                lines: [
                    { orderLineId: orderLineIdA, quantity: 1 },
                    { orderLineId: orderLineIdB, quantity: 1 },
                ],
                handler: {
                    code: manualFulfillmentHandler.code,
                    arguments: [{ name: 'method', value: 'Test' }],
                },
            },
        });

        fulfillmentGuard.assertSuccess(addFulfillmentToOrder);

        // Each order transition opens a savepoint on the shared connection. When they ran
        // concurrently this threw `savepoint "typeorm_N" does not exist`.
        const { transitionFulfillmentToState } = await adminClient.query(transitFulfillmentDocument, {
            id: addFulfillmentToOrder.id,
            state: 'Shipped',
        });

        fulfillmentGuard.assertSuccess(transitionFulfillmentToState);
        expect(transitionFulfillmentToState.state).toBe('Shipped');
    });
});
