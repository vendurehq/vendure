/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, OwnerKind } from '@vendure/common/lib/generated-types';
import {
    manualFulfillmentHandler as coreManualFulfillmentHandler,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    EventBus,
    FulfillmentHandler,
    PaymentMethodHandler,
    ShippingCalculator,
    ShippingMethodEvent,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { manualFulfillmentHandler } from '../src/config/fulfillment/manual-fulfillment-handler';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { shippingMethodFragment } from './graphql/fragments-admin';
import { graphql, ResultOf } from './graphql/graphql-admin';
import {
    createPromotionDocument,
    createShippingMethodDocument,
    deleteShippingMethodDocument,
    getOrderDocument,
    getShippingMethodListDocument,
    updateShippingMethodDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    addPaymentDocument,
    applyCouponCodeDocument,
    getActiveOrderDocument,
    getActiveShippingMethodsDocument,
    setCustomerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';
import { listVariantsInStores } from './utils/store-catalog-listing';

/** A payment provider which takes a while to answer. */
const slowPaymentMethod = new PaymentMethodHandler({
    code: 'slow-shipping-test-payment-method',
    description: [{ languageCode: LanguageCode.en, value: 'Slow payment method' }],
    args: {},
    createPayment: async (ctx, order, amount) => {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return { amount, state: 'Settled', transactionId: `slow-${order.code}` };
    },
    settlePayment: () => ({ success: true }),
});

const TEST_METADATA = {
    foo: 'bar',
    baz: [1, 2, 3],
};

const otherFulfillmentHandler = new FulfillmentHandler({
    code: 'other-fulfillment-handler',
    description: [{ languageCode: LanguageCode.en, value: 'Other fulfillment handler' }],
    args: {},
    createFulfillment: () => ({}),
});

const calculatorWithMetadata = new ShippingCalculator({
    code: 'calculator-with-metadata',
    description: [{ languageCode: LanguageCode.en, value: 'Has metadata' }],
    args: {},
    calculate: () => {
        return {
            price: 100,
            priceIncludesTax: true,
            taxRate: 0,
            metadata: TEST_METADATA,
        };
    },
});
const calculatorCountingShippingLines = new ShippingCalculator({
    code: 'calculator-counting-shipping-lines',
    description: [{ languageCode: LanguageCode.en, value: 'Counts shipping lines' }],
    args: {},
    calculate: (ctx, order) => {
        return {
            price: 100,
            priceIncludesTax: true,
            taxRate: 0,
            metadata: { shippingLineCount: order.shippingLines.length },
        };
    },
});

const shippingMethodGuard: ErrorResultGuard<
    NonNullable<ResultOf<typeof getShippingMethodDocument>['shippingMethod']>
> = createErrorResultGuard(input => !!input);

const activeShippingMethodsGuard: ErrorResultGuard<
    NonNullable<Array<ResultOf<typeof getActiveShippingMethodsDocument>['activeShippingMethods']>>
> = createErrorResultGuard(input => input.length > 0);

/** The id of the Store which a new install starts with. */
const DEFAULT_STORE_ID = 'T_1';

describe('ShippingMethod resolver', () => {
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod, slowPaymentMethod],
        },
        shippingOptions: {
            shippingEligibilityCheckers: [defaultShippingEligibilityChecker],
            shippingCalculators: [
                defaultShippingCalculator,
                calculatorWithMetadata,
                calculatorCountingShippingLines,
            ],
            fulfillmentHandlers: [coreManualFulfillmentHandler, otherFulfillmentHandler],
        },
    });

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
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('shippingEligibilityCheckers', async () => {
        const { shippingEligibilityCheckers } = await adminClient.query(getEligibilityCheckersDocument);

        expect(shippingEligibilityCheckers).toEqual([
            {
                args: [
                    {
                        description: 'Order is eligible only if its total is greater or equal to this value',
                        label: 'Minimum order value',
                        name: 'orderMinimum',
                        type: 'int',
                        ui: {
                            component: 'currency-form-input',
                        },
                    },
                ],
                code: 'default-shipping-eligibility-checker',
                description: 'Default Shipping Eligibility Checker',
            },
        ]);
    });

    it('shippingCalculators', async () => {
        const { shippingCalculators } = await adminClient.query(getCalculatorsDocument);

        expect(shippingCalculators).toEqual([
            {
                args: [
                    {
                        ui: {
                            component: 'currency-form-input',
                        },
                        description: null,
                        label: 'Shipping price',
                        name: 'rate',
                        type: 'int',
                    },
                    {
                        label: 'Price includes tax',
                        name: 'includesTax',
                        type: 'string',
                        description: null,
                        ui: {
                            component: 'select-form-input',
                            options: [
                                {
                                    label: [{ languageCode: LanguageCode.en, value: 'Includes tax' }],
                                    value: 'include',
                                },
                                {
                                    label: [{ languageCode: LanguageCode.en, value: 'Excludes tax' }],
                                    value: 'exclude',
                                },
                                {
                                    label: [
                                        { languageCode: LanguageCode.en, value: 'Auto (based on Channel)' },
                                    ],
                                    value: 'auto',
                                },
                            ],
                        },
                    },
                    {
                        ui: {
                            component: 'number-form-input',
                            min: 0,
                            suffix: '%',
                        },
                        description: null,
                        label: 'Tax rate',
                        name: 'taxRate',
                        type: 'float',
                    },
                    {
                        ui: null,
                        description:
                            'Uses the rate of the default tax category for the destination of the order. The tax rate above applies only when that category has no rate for the destination',
                        label: 'Tax by destination',
                        name: 'taxByDestination',
                        type: 'boolean',
                    },
                ],
                code: 'default-shipping-calculator',
                description: 'Default Flat-Rate Shipping Calculator',
            },
            {
                args: [],
                code: 'calculator-with-metadata',
                description: 'Has metadata',
            },
            {
                args: [],
                code: 'calculator-counting-shipping-lines',
                description: 'Counts shipping lines',
            },
        ]);
    });

    it('shippingMethods', async () => {
        const { shippingMethods } = await adminClient.query(getShippingMethodListDocument);
        expect(shippingMethods.totalItems).toEqual(3);
        expect(shippingMethods.items[0].code).toBe('standard-shipping');
        expect(shippingMethods.items[1].code).toBe('express-shipping');
        expect(shippingMethods.items[2].code).toBe('express-shipping-taxed');
    });

    it('shippingMethod', async () => {
        const { shippingMethod } = await adminClient.query(getShippingMethodDocument, {
            id: 'T_1',
        });
        shippingMethodGuard.assertSuccess(shippingMethod);
        expect(shippingMethod.code).toBe('standard-shipping');
    });

    it('createShippingMethod', async () => {
        const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
            input: {
                code: 'new-method',
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [
                        {
                            name: 'orderMinimum',
                            value: '0',
                        },
                    ],
                },
                calculator: {
                    code: calculatorWithMetadata.code,
                    arguments: [],
                },
                translations: [{ languageCode: LanguageCode.en, name: 'new method', description: '' }],
            },
        });

        expect(createShippingMethod).toEqual({
            id: 'T_4',
            code: 'new-method',
            name: 'new method',
            description: '',
            calculator: {
                code: 'calculator-with-metadata',
                args: [],
            },
            checker: {
                code: 'default-shipping-eligibility-checker',
                args: [
                    {
                        name: 'orderMinimum',
                        value: '0',
                    },
                ],
            },
        });
    });

    it('testShippingMethod', async () => {
        const { testShippingMethod } = await adminClient.query(testShippingMethodDocument, {
            input: {
                calculator: {
                    code: calculatorWithMetadata.code,
                    arguments: [],
                },
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [
                        {
                            name: 'orderMinimum',
                            value: '0',
                        },
                    ],
                },
                lines: [{ productVariantId: 'T_1', quantity: 1 }],
                shippingAddress: {
                    streetLine1: '',
                    countryCode: 'GB',
                },
            },
        });

        expect(testShippingMethod).toEqual({
            eligible: true,
            quote: {
                price: 100,
                priceWithTax: 100,
                metadata: TEST_METADATA,
            },
        });
    });

    it('testShippingMethod prices an order with no shipping lines', async () => {
        const { testShippingMethod } = await adminClient.query(testShippingMethodDocument, {
            input: {
                calculator: {
                    code: calculatorCountingShippingLines.code,
                    arguments: [],
                },
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                lines: [{ productVariantId: 'T_1', quantity: 1 }],
                shippingAddress: {
                    streetLine1: '',
                    countryCode: 'GB',
                },
            },
        });

        expect(testShippingMethod.quote?.metadata).toEqual({ shippingLineCount: 0 });
    });

    it('testEligibleShippingMethods', async () => {
        const { testEligibleShippingMethods } = await adminClient.query(testEligibleShippingMethodsDocument, {
            input: {
                lines: [{ productVariantId: 'T_1', quantity: 1 }],
                shippingAddress: {
                    streetLine1: '',
                    countryCode: 'GB',
                },
            },
        });

        expect(testEligibleShippingMethods).toEqual([
            {
                id: 'T_4',
                name: 'new method',
                description: '',
                price: 100,
                priceWithTax: 100,
                metadata: TEST_METADATA,
            },

            {
                id: 'T_1',
                name: 'Standard Shipping',
                description: '',
                price: 500,
                priceWithTax: 500,
                metadata: null,
            },
            {
                id: 'T_2',
                name: 'Express Shipping',
                description: '',
                price: 1000,
                priceWithTax: 1000,
                metadata: null,
            },
            {
                id: 'T_3',
                name: 'Express Shipping (Taxed)',
                description: '',
                price: 1000,
                priceWithTax: 1200,
                metadata: null,
            },
        ]);
    });

    it('updateShippingMethod', async () => {
        const { updateShippingMethod } = await adminClient.query(updateShippingMethodDocument, {
            input: {
                id: 'T_4',
                translations: [{ languageCode: LanguageCode.en, name: 'changed method', description: '' }],
            },
        });

        expect(updateShippingMethod.name).toBe('changed method');
    });

    // https://github.com/vendurehq/vendure/issues/5763
    it('updateShippingMethod sets the fulfillment handler', async () => {
        await adminClient.query(updateShippingMethodDocument, {
            input: { id: 'T_4', translations: [], fulfillmentHandler: otherFulfillmentHandler.code },
        });

        const { shippingMethod } = await adminClient.query(
            graphql(`
                query ShippingMethodFulfillmentHandler($id: ID!) {
                    shippingMethod(id: $id) {
                        id
                        fulfillmentHandlerCode
                    }
                }
            `),
            { id: 'T_4' },
        );
        expect(shippingMethod?.fulfillmentHandlerCode).toBe(otherFulfillmentHandler.code);
    });

    it('deleteShippingMethod', async () => {
        const listResult1 = await adminClient.query(getShippingMethodListDocument);
        expect(listResult1.shippingMethods.items.map(i => i.id)).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);

        const { deleteShippingMethod } = await adminClient.query(deleteShippingMethodDocument, {
            id: 'T_4',
        });

        expect(deleteShippingMethod).toEqual({
            result: DeletionResult.DELETED,
            message: null,
        });

        const listResult2 = await adminClient.query(getShippingMethodListDocument);
        expect(listResult2.shippingMethods.items.map(i => i.id)).toEqual(['T_1', 'T_2', 'T_3']);
    });

    describe('argument ordering', () => {
        it('createShippingMethod corrects order of arguments', async () => {
            const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
                input: {
                    code: 'new-method',
                    fulfillmentHandler: manualFulfillmentHandler.code,
                    checker: {
                        code: defaultShippingEligibilityChecker.code,
                        arguments: [
                            {
                                name: 'orderMinimum',
                                value: '0',
                            },
                        ],
                    },
                    calculator: {
                        code: defaultShippingCalculator.code,
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'taxRate', value: '20' },
                            { name: 'includesTax', value: 'include' },
                        ],
                    },
                    translations: [{ languageCode: LanguageCode.en, name: 'new method', description: '' }],
                },
            });

            expect(createShippingMethod.calculator).toEqual({
                code: defaultShippingCalculator.code,
                args: [
                    { name: 'rate', value: '500' },
                    { name: 'includesTax', value: 'include' },
                    { name: 'taxRate', value: '20' },
                ],
            });
        });

        it('updateShippingMethod corrects order of arguments', async () => {
            const { updateShippingMethod } = await adminClient.query(updateShippingMethodDocument, {
                input: {
                    id: 'T_5',
                    translations: [],
                    calculator: {
                        code: defaultShippingCalculator.code,
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'taxRate', value: '20' },
                            { name: 'includesTax', value: 'include' },
                        ],
                    },
                },
            });

            expect(updateShippingMethod.calculator).toEqual({
                code: defaultShippingCalculator.code,
                args: [
                    { name: 'rate', value: '500' },
                    { name: 'includesTax', value: 'include' },
                    { name: 'taxRate', value: '20' },
                ],
            });
        });

        it('get shippingMethod preserves correct ordering', async () => {
            const { shippingMethod } = await adminClient.query(getShippingMethodDocument, {
                id: 'T_5',
            });

            expect(shippingMethod?.calculator.args).toEqual([
                { name: 'rate', value: '500' },
                { name: 'includesTax', value: 'include' },
                { name: 'taxRate', value: '20' },
            ]);
        });

        it('testShippingMethod corrects order of arguments', async () => {
            const { testShippingMethod } = await adminClient.query(testShippingMethodDocument, {
                input: {
                    calculator: {
                        code: defaultShippingCalculator.code,
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'taxRate', value: '0' },
                            { name: 'includesTax', value: 'include' },
                        ],
                    },
                    checker: {
                        code: defaultShippingEligibilityChecker.code,
                        arguments: [
                            {
                                name: 'orderMinimum',
                                value: '0',
                            },
                        ],
                    },
                    lines: [{ productVariantId: 'T_1', quantity: 1 }],
                    shippingAddress: {
                        streetLine1: '',
                        countryCode: 'GB',
                    },
                },
            });

            expect(testShippingMethod).toEqual({
                eligible: true,
                quote: {
                    metadata: null,
                    price: 500,
                    priceWithTax: 500,
                },
            });
        });
    });

    it('returns only active shipping methods', async () => {
        // Arrange: Delete all existing shipping methods using deleteShippingMethod
        const { shippingMethods } = await adminClient.query(getShippingMethodListDocument);

        for (const method of shippingMethods.items) {
            await adminClient.query(deleteShippingMethodDocument, {
                id: method.id,
            });
        }

        // Create a new active shipping method
        await adminClient.query(createShippingMethodDocument, {
            input: {
                code: 'active-method',
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: {
                    code: defaultShippingCalculator.code,
                    arguments: [],
                },
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Active Method',
                        description: 'This is an active shipping method',
                    },
                ],
            },
        });

        // Act: Query active shipping methods
        const { activeShippingMethods } = await shopClient.query(getActiveShippingMethodsDocument);

        activeShippingMethodsGuard.assertSuccess(activeShippingMethods);
        // Assert: Ensure only the new active method is returned
        expect(activeShippingMethods).toHaveLength(1);
        expect(activeShippingMethods[0].code).toBe('active-method');
        expect(activeShippingMethods[0].name).toBe('Active Method');
        expect(activeShippingMethods[0].description).toBe('This is an active shipping method');
    });

    // https://github.com/vendure-ecommerce/vendure/issues/4492
    // A ShippingMethod is used in the Store which owns it, so a new owner takes it out of the carts
    // of the previous one.
    describe('shipping line removal on owner change', () => {
        const STORE_TOKEN = 'shipping-test-channel-token';
        let storeId: string;
        let shippingMethodId: string;

        beforeAll(async () => {
            ({ storeId } = await createStore(adminClient, {
                code: 'shipping-test-channel',
                token: STORE_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            }));

            const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
                input: {
                    code: 'channel-test-method',
                    fulfillmentHandler: manualFulfillmentHandler.code,
                    checker: {
                        code: defaultShippingEligibilityChecker.code,
                        arguments: [{ name: 'orderMinimum', value: '0' }],
                    },
                    calculator: {
                        code: defaultShippingCalculator.code,
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'includesTax', value: 'auto' },
                            { name: 'taxRate', value: '0' },
                        ],
                    },
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Channel Test Method', description: '' },
                    ],
                    owner: { kind: OwnerKind.STORE, storeId },
                },
            });
            shippingMethodId = createShippingMethod.id;

            await listVariantsInStores(adminClient, ['T_1'], [storeId]);
        });

        it('recalculates active orders when the shipping method moves to another Store', async () => {
            shopClient.setSalesChannelToken(STORE_TOKEN);
            try {
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                await shopClient.query(setShippingMethodDocument, {
                    shippingMethods: [{ shippingMethodId }],
                });

                const { activeOrder: orderBefore } = await shopClient.query(getActiveOrderDocument);
                expect(orderBefore!.shippingLines).toHaveLength(1);
                expect(orderBefore!.shippingLines[0].shippingMethod?.id).toBe(shippingMethodId);
                expect(orderBefore!.shipping).toBe(500);
                expect(orderBefore!.total).toBe(Number(orderBefore!.subTotal) + 500);

                await moveShippingMethod(shippingMethodId, DEFAULT_STORE_ID);

                const { activeOrder: orderAfter } = await shopClient.query(getActiveOrderDocument);
                expect(orderAfter!.shippingLines).toHaveLength(0);
                expect(orderAfter!.shipping).toBe(0);
                expect(orderAfter!.shippingWithTax).toBe(0);
                expect(orderAfter!.total).toBe(orderAfter!.subTotal);
                expect(orderAfter!.totalWithTax).toBe(orderAfter!.subTotalWithTax);
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        // OSS-1828: the price of an Order in ArrangingPayment is frozen
        it('leaves an order in ArrangingPayment alone when its shipping method moves', async () => {
            await moveShippingMethod(shippingMethodId, storeId);
            shopClient.setSalesChannelToken(STORE_TOKEN);
            try {
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
                await shopClient.query(setShippingMethodDocument, {
                    shippingMethods: [{ shippingMethodId }],
                });
                await shopClient.query(setShippingAddressDocument, {
                    input: { streetLine1: '1 Test Street', countryCode: 'GB' },
                });
                await shopClient.query(setCustomerDocument, {
                    input: { firstName: 'Frozen', lastName: 'Shipping', emailAddress: 'frozen@test.com' },
                });
                const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
                    state: 'ArrangingPayment',
                });
                expect((transitionOrderToState as { state: string }).state).toBe('ArrangingPayment');
                const { activeOrder: before } = await shopClient.query(getActiveOrderDocument);

                await moveShippingMethod(shippingMethodId, DEFAULT_STORE_ID);

                const { activeOrder: after } = await shopClient.query(getActiveOrderDocument);
                expect(after!.state).toBe('ArrangingPayment');
                expect(after!.shippingLines).toHaveLength(1);
                expect(after!.shipping).toBe(500);
                expect(after!.totalWithTax).toBe(before!.totalWithTax);
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        it('historical orders still resolve the shipping method after it moves', async () => {
            try {
                await moveShippingMethod(shippingMethodId, storeId);

                adminClient.setSalesChannelToken(STORE_TOKEN);
                await adminClient.query(createPaymentMethodForShippingTestDocument, {
                    input: {
                        code: testSuccessfulPaymentMethod.code,
                        translations: [
                            { languageCode: LanguageCode.en, name: 'Test Payment Method', description: '' },
                        ],
                        enabled: true,
                        handler: {
                            code: testSuccessfulPaymentMethod.code,
                            arguments: [],
                        },
                    },
                });
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

                shopClient.setSalesChannelToken(STORE_TOKEN);
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                await shopClient.query(setShippingMethodDocument, {
                    shippingMethods: [{ shippingMethodId }],
                });
                await shopClient.query(setCustomerDocument, {
                    input: {
                        firstName: 'Test',
                        lastName: 'Customer',
                        emailAddress: 'shipping-test@test.com',
                    },
                });
                await shopClient.query(setShippingAddressDocument, {
                    input: {
                        streetLine1: '1 Test Street',
                        countryCode: 'GB',
                    },
                });
                await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
                const { addPaymentToOrder: completedOrder } = await shopClient.query(addPaymentDocument, {
                    input: {
                        method: testSuccessfulPaymentMethod.code,
                        metadata: {},
                    },
                });

                await moveShippingMethod(shippingMethodId, DEFAULT_STORE_ID);

                adminClient.setSalesChannelToken(STORE_TOKEN);
                const { order } = await adminClient.query(getOrderDocument, {
                    id: (completedOrder as { id: string }).id,
                });
                expect(order!.shippingLines).toHaveLength(1);
                expect(order!.shippingLines[0].shippingMethod?.id).toBe(shippingMethodId);
                expect(order!.shippingLines[0].shippingMethod?.name).toBe('Channel Test Method');
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        // #4152 — an Order which is paid while the owner change waits for its lock is no longer a
        // cart, so its shipping line and totals must be left alone. Skipped on sql.js: row locks are a
        // no-op there and requests share one connection, so this race is not prevented on SQLite.
        const itOnRealDb = process.env.DB && process.env.DB !== 'sqljs' ? it : it.skip;
        itOnRealDb(
            'does not reprice an order which was paid while the owner change waited for it',
            async () => {
                try {
                    await moveShippingMethod(shippingMethodId, storeId);
                    adminClient.setSalesChannelToken(STORE_TOKEN);
                    await adminClient.query(createPaymentMethodForShippingTestDocument, {
                        input: {
                            code: slowPaymentMethod.code,
                            translations: [{ languageCode: LanguageCode.en, name: 'Slow', description: '' }],
                            enabled: true,
                            handler: { code: slowPaymentMethod.code, arguments: [] },
                        },
                    });
                    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

                    shopClient.setSalesChannelToken(STORE_TOKEN);
                    await shopClient.asAnonymousUser();
                    await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
                    await shopClient.query(setShippingMethodDocument, {
                        shippingMethods: [{ shippingMethodId }],
                    });
                    await shopClient.query(setCustomerDocument, {
                        input: {
                            firstName: 'Paid',
                            lastName: 'Meanwhile',
                            emailAddress: 'paid-meanwhile@test.com',
                        },
                    });
                    await shopClient.query(setShippingAddressDocument, {
                        input: { streetLine1: '1 Test Street', countryCode: 'GB' },
                    });
                    await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });

                    const [{ addPaymentToOrder: paidOrder }] = await Promise.all([
                        shopClient.query(addPaymentDocument, {
                            input: { method: slowPaymentMethod.code, metadata: {} },
                        }),
                        // Starts while the payment holds the Order, which is still active until it commits.
                        new Promise(resolve => setTimeout(resolve, 300)).then(() =>
                            moveShippingMethod(shippingMethodId, DEFAULT_STORE_ID),
                        ),
                    ]);
                    expect((paidOrder as { state: string }).state).toBe('PaymentSettled');

                    adminClient.setSalesChannelToken(STORE_TOKEN);
                    const { order } = await adminClient.query(getOrderDocument, {
                        id: (paidOrder as { id: string }).id,
                    });
                    expect(order!.shippingLines).toHaveLength(1);
                    expect(order!.shipping).toBe(500);
                } finally {
                    shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                }
            },
        );
    });

    // https://github.com/vendure-ecommerce/vendure/issues/4494
    describe('shipping line removal on owner change - additional scenarios', () => {
        const ROLLBACK_METHOD_CODE = 'rollback-test-method';
        const GBP_CHANNEL_TOKEN = 'gbp-shipping-channel-token';
        const SECOND_CHANNEL_TOKEN = 'second-shipping-channel-token';
        let gbpStoreId: string;
        let secondStoreId: string;
        let gbpMethodId: string;
        let secondMethodId: string;
        let rollbackMethodId: string;

        function shippingMethodInput(code: string, name: string, storeId: string, rate = '500') {
            return {
                code,
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: {
                    code: defaultShippingEligibilityChecker.code,
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: {
                    code: defaultShippingCalculator.code,
                    arguments: [
                        { name: 'rate', value: rate },
                        { name: 'includesTax', value: 'auto' },
                        { name: 'taxRate', value: '0' },
                    ],
                },
                translations: [{ languageCode: LanguageCode.en, name, description: '' }],
                owner: { kind: OwnerKind.STORE, storeId },
            };
        }

        async function createMethod(code: string, name: string, storeId: string) {
            const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
                input: shippingMethodInput(code, name, storeId),
            });
            return createShippingMethod.id;
        }

        beforeAll(async () => {
            ({ storeId: gbpStoreId } = await createStore(adminClient, {
                code: 'gbp-shipping-channel',
                token: GBP_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            }));

            ({ storeId: secondStoreId } = await createStore(adminClient, {
                code: 'second-shipping-channel',
                token: SECOND_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            }));

            gbpMethodId = await createMethod('gbp-method', 'GBP Method', gbpStoreId);
            secondMethodId = await createMethod('second-method', 'Second Method', secondStoreId);
            rollbackMethodId = await createMethod(ROLLBACK_METHOD_CODE, 'Rollback Method', secondStoreId);
            await listVariantsInStores(adminClient, ['T_1'], [gbpStoreId, secondStoreId]);

            // Simulate a mid-removal failure to prove the transaction rolls back.
            const eventBus = server.app.get(EventBus);
            eventBus.registerBlockingEventHandler({
                id: 'e2e-4494-rollback-shipping-method-throw',
                event: ShippingMethodEvent,
                handler: async event => {
                    if (
                        event.type === 'updated' &&
                        event.previousOwner &&
                        event.entity.code === ROLLBACK_METHOD_CODE
                    ) {
                        throw new Error('Simulated failure during shipping method removal');
                    }
                },
            });
        });

        async function createActiveOrder(channelToken: string, shippingMethodId: string) {
            shopClient.setSalesChannelToken(channelToken);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            await shopClient.query(setShippingMethodDocument, {
                shippingMethods: [{ shippingMethodId }],
            });
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            return activeOrder!;
        }

        it('recalculates every affected active order in a Store, not just the first', async () => {
            try {
                const orderA = await createActiveOrder(SECOND_CHANNEL_TOKEN, secondMethodId);
                const orderB = await createActiveOrder(SECOND_CHANNEL_TOKEN, secondMethodId);
                expect(orderA.id).not.toBe(orderB.id);
                expect(orderA.shipping).toBe(500);
                expect(orderB.shipping).toBe(500);

                await moveShippingMethod(secondMethodId, DEFAULT_STORE_ID);

                adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                for (const orderId of [orderA.id, orderB.id]) {
                    const { order } = await adminClient.query(getOrderDocument, { id: orderId });
                    expect(order!.shippingLines).toHaveLength(0);
                    expect(order!.shipping).toBe(0);
                    expect(order!.total).toBe(order!.subTotal);
                }
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                // Restore the owner for later tests.
                await moveShippingMethod(secondMethodId, secondStoreId);
            }
        });

        it('only recalculates the orders of the moved method, preserving currency', async () => {
            try {
                const gbpOrder = await createActiveOrder(GBP_CHANNEL_TOKEN, gbpMethodId);
                const usdOrder = await createActiveOrder(SECOND_CHANNEL_TOKEN, secondMethodId);
                expect(gbpOrder.currencyCode).toBe(CurrencyCode.GBP);
                expect(gbpOrder.shipping).toBe(500);
                expect(usdOrder.shipping).toBe(500);

                // Move the method of the GBP Store while the admin acts from the default
                // (USD) Store: recalculation must still use the order's GBP currency.
                await moveShippingMethod(gbpMethodId, DEFAULT_STORE_ID);

                adminClient.setSalesChannelToken(GBP_CHANNEL_TOKEN);
                const { order: gbpAfter } = await adminClient.query(getOrderDocument, { id: gbpOrder.id });
                expect(gbpAfter!.shippingLines).toHaveLength(0);
                expect(gbpAfter!.shipping).toBe(0);
                expect(gbpAfter!.total).toBe(gbpAfter!.subTotal);
                expect(gbpAfter!.currencyCode).toBe(CurrencyCode.GBP);

                adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                const { order: usdAfter } = await adminClient.query(getOrderDocument, { id: usdOrder.id });
                expect(usdAfter!.shippingLines).toHaveLength(1);
                expect(usdAfter!.shipping).toBe(500);
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        it('recalculates promotion-adjusted totals after the method moves', async () => {
            const couponCode = 'SHIPPING-4494';
            try {
                const methodId = await createMethod('promo-method', 'Promo Method', secondStoreId);

                // The promotion is only active in the Store it is created in.
                adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                await adminClient.query(createPromotionDocument, {
                    input: {
                        enabled: true,
                        couponCode,
                        translations: [
                            { languageCode: LanguageCode.en, name: '10% off order', description: '' },
                        ],
                        conditions: [],
                        actions: [
                            {
                                code: 'order_percentage_discount',
                                arguments: [{ name: 'discount', value: '10' }],
                            },
                        ],
                    },
                });
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

                shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
                await shopClient.query(setShippingMethodDocument, {
                    shippingMethods: [{ shippingMethodId: methodId }],
                });
                await shopClient.query(applyCouponCodeDocument, { couponCode });

                const { activeOrder: before } = await shopClient.query(getActiveOrderDocument);
                expect(before!.shipping).toBe(500);
                expect(before!.discounts.length).toBeGreaterThan(0);
                const discountedSubTotal = before!.subTotal;

                await moveShippingMethod(methodId, DEFAULT_STORE_ID);

                shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                const { activeOrder: after } = await shopClient.query(getActiveOrderDocument);
                expect(after!.shippingLines).toHaveLength(0);
                expect(after!.shipping).toBe(0);
                expect(after!.discounts.length).toBeGreaterThan(0);
                expect(after!.subTotal).toBe(discountedSubTotal);
                expect(after!.total).toBe(after!.subTotal);
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        it('rolls back the owner change when the removal handler fails', async () => {
            try {
                const order = await createActiveOrder(SECOND_CHANNEL_TOKEN, rollbackMethodId);
                expect(order.shippingLines).toHaveLength(1);

                await expect(moveShippingMethod(rollbackMethodId, DEFAULT_STORE_ID)).rejects.toThrow();

                // The rolled-back transaction must leave the order untouched.
                shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.shippingLines).toHaveLength(1);
                expect(activeOrder!.shippingLines[0].shippingMethod?.id).toBe(rollbackMethodId);
                expect(activeOrder!.shipping).toBe(500);
            } finally {
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });
    });

    /** Gives the ShippingMethod a new owner Store, as a global admin: no Store reads the method of another. */
    async function moveShippingMethod(id: string, storeId: string) {
        adminClient.setSalesChannelToken(null);
        try {
            await adminClient.query(updateShippingMethodDocument, {
                input: { id, owner: { kind: OwnerKind.STORE, storeId }, translations: [] },
            });
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    }
});

const getShippingMethodDocument = graphql(
    `
        query GetShippingMethod($id: ID!) {
            shippingMethod(id: $id) {
                ...ShippingMethod
            }
        }
    `,
    [shippingMethodFragment],
);

const getEligibilityCheckersDocument = graphql(`
    query GetEligibilityCheckers {
        shippingEligibilityCheckers {
            code
            description
            args {
                name
                type
                description
                label
                ui
            }
        }
    }
`);

const getCalculatorsDocument = graphql(`
    query GetCalculators {
        shippingCalculators {
            code
            description
            args {
                name
                type
                description
                label
                ui
            }
        }
    }
`);

const testShippingMethodDocument = graphql(`
    query TestShippingMethod($input: TestShippingMethodInput!) {
        testShippingMethod(input: $input) {
            eligible
            quote {
                price
                priceWithTax
                metadata
            }
        }
    }
`);

export const testEligibleShippingMethodsDocument = graphql(`
    query TestEligibleMethods($input: TestEligibleShippingMethodsInput!) {
        testEligibleShippingMethods(input: $input) {
            id
            name
            description
            price
            priceWithTax
            metadata
        }
    }
`);

const createPaymentMethodForShippingTestDocument = graphql(`
    mutation CreatePaymentMethodForShippingTest($input: CreatePaymentMethodInput!) {
        createPaymentMethod(input: $input) {
            id
            code
            name
        }
    }
`);
