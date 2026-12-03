/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    manualFulfillmentHandler,
    mergeConfig,
    minimumOrderAmount,
    orderFixedDiscount,
    OrderLevelTaxCalculationStrategy,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { FragmentOf } from './graphql/graphql-admin';
import {
    createPromotionDocument,
    createShippingMethodDocument,
    updateChannelDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveOrderDocument,
    setShippingMethodDocument,
    testOrderFragment,
} from './graphql/shop-definitions';

// OSS-1824: Vendure adds up the totals during a pricing run itself. With
// OrderLevelTaxCalculationStrategy the tax is rounded once per rate group, for the totals that
// promotions see as well as for the stored prices.
describe('OrderLevelTaxCalculationStrategy', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            taxOptions: { orderTaxCalculationStrategy: new OrderLevelTaxCalculationStrategy() },
        }),
    );
    const orderGuard: ErrorResultGuard<FragmentOf<typeof testOrderFragment>> = createErrorResultGuard(
        input => !!input.lines,
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('shows promotions the subtotal with the tax rounded once per rate group', async () => {
        // 20% of 87 is 17.4: rounded per line, three lines have 51 tax and a gross subtotal of 312.
        // Rounded once for the group, 52.2 is 52, and the gross subtotal is 313.
        await adminClient.query(updateProductVariantsDocument, {
            input: ['T_1', 'T_2', 'T_3'].map(id => ({ id, price: 87 })),
        });
        await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                conditions: [
                    {
                        code: minimumOrderAmount.code,
                        arguments: [
                            { name: 'amount', value: '313' },
                            { name: 'taxInclusive', value: 'true' },
                        ],
                    },
                ],
                actions: [{ code: orderFixedDiscount.code, arguments: [{ name: 'discount', value: '10' }] }],
                translations: [{ languageCode: LanguageCode.en, name: 'Over 313 with tax' }],
            },
        });
        await shopClient.asAnonymousUser();
        for (const id of ['T_1', 'T_2', 'T_3']) {
            await shopClient.query(addItemToOrderDocument, { productVariantId: id, quantity: 1 });
        }

        const { activeOrder } = await shopClient.query(getActiveOrderDocument);

        expect(activeOrder!.discounts.map(d => d.description)).toEqual(['Over 313 with tax']);
    });

    it('keeps the gross price of a tax-inclusive shipping line, and moves its net', async () => {
        await adminClient.query(updateChannelDocument, { input: { id: 'T_1', pricesIncludeTax: true } });
        const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
            input: {
                code: 'gross-345',
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: {
                    code: defaultShippingCalculator.code,
                    arguments: [
                        { name: 'rate', value: '345' },
                        { name: 'includesTax', value: 'auto' },
                        { name: 'taxRate', value: '20' },
                    ],
                },
                translations: [{ languageCode: LanguageCode.en, name: 'gross 345', description: '' }],
            },
        });
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_4', quantity: 1 });

        const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
            id: [createShippingMethod.id],
        });
        orderGuard.assertSuccess(setOrderShippingMethod);

        // 345 / 1.2 is 287.5, so the net from the rate is 288. Rounded for the group, the tax is 20%
        // of 288 = 57.6, rounded to 58, and the shipping line keeps its gross: 345 - 58 = 287.
        expect(setOrderShippingMethod.shipping).toBe(287);
        expect(setOrderShippingMethod.shippingWithTax).toBe(345);
    });
});
