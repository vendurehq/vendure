import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, ErrorCode } from '@vendure/common/lib/generated-shop-types';
import {
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    dummyPaymentHandler,
    LanguageCode,
    manualFulfillmentHandler,
    Order,
    PaymentMethod,
    PaymentMethodEligibilityChecker,
    PaymentMethodService,
    RequestContextService,
    ShippingMethodService,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { FragmentOf, graphql } from './graphql/graphql-admin';
import { ResultOf as ResultOfShop } from './graphql/graphql-shop';
import { createShippingMethodDocument } from './graphql/shared-definitions';
import {
    activePaymentMethodsQueryDocument,
    addItemToOrderDocument,
    addPaymentDocument,
    getEligiblePaymentMethodsDocument,
} from './graphql/shop-definitions';
import { proceedToArrangingPayment } from './utils/test-order-utils';

const checkerSpy = vi.fn();

const minPriceChecker = new PaymentMethodEligibilityChecker({
    code: 'min-price-checker',
    description: [{ languageCode: LanguageCode.en, value: 'Min price checker' }],
    args: {
        minPrice: {
            type: 'int',
        },
    },
    check(ctx, order, args) {
        checkerSpy();
        if (order.totalWithTax >= args.minPrice) {
            return true;
        } else {
            return 'Order total too low';
        }
    },
});

describe('PaymentMethod resolver', () => {
    type AddPaymentSuccessResult = Exclude<
        ResultOfShop<typeof addPaymentDocument>['addPaymentToOrder'],
        { errorCode: string }
    >;
    const orderGuard: ErrorResultGuard<AddPaymentSuccessResult> = createErrorResultGuard(
        input => !!input.lines,
    );

    type PaymentMethodType = FragmentOf<typeof paymentMethodFragment>;
    const paymentMethodGuard: ErrorResultGuard<PaymentMethodType> = createErrorResultGuard(
        input => !!input.id,
    );

    type ActivePaymentMethodType = NonNullable<
        ResultOfShop<typeof activePaymentMethodsQueryDocument>['activePaymentMethods'][number]
    >;
    const activePaymentMethodGuard: ErrorResultGuard<ActivePaymentMethodType> = createErrorResultGuard(
        input => !!input && !!input.id,
    );

    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        // logger: new DefaultLogger(),
        paymentOptions: {
            paymentMethodEligibilityCheckers: [minPriceChecker],
            paymentMethodHandlers: [dummyPaymentHandler],
        },
    });

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('create', async () => {
        const { createPaymentMethod } = await adminClient.query(createPaymentMethodDocument, {
            input: {
                code: 'no-checks',
                enabled: true,
                handler: {
                    code: dummyPaymentHandler.code,
                    arguments: [{ name: 'automaticSettle', value: 'true' }],
                },
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'No Checker',
                        description: 'This is a test payment method',
                    },
                ],
            },
        });

        expect(createPaymentMethod).toEqual({
            id: 'T_1',
            name: 'No Checker',
            code: 'no-checks',
            description: 'This is a test payment method',
            enabled: true,
            checker: null,
            handler: {
                args: [
                    {
                        name: 'automaticSettle',
                        value: 'true',
                    },
                ],
                code: 'dummy-payment-handler',
            },
            translations: [
                {
                    description: 'This is a test payment method',
                    id: 'T_1',
                    languageCode: 'en',
                    name: 'No Checker',
                },
            ],
        });
    });

    it('update', async () => {
        const { updatePaymentMethod } = await adminClient.query(updatePaymentMethodDocument, {
            input: {
                id: 'T_1',
                checker: {
                    code: minPriceChecker.code,
                    arguments: [{ name: 'minPrice', value: '0' }],
                },
                handler: {
                    code: dummyPaymentHandler.code,
                    arguments: [{ name: 'automaticSettle', value: 'false' }],
                },
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        description: 'modified',
                    },
                ],
            },
        });

        expect(updatePaymentMethod).toEqual({
            id: 'T_1',
            name: 'No Checker',
            code: 'no-checks',
            description: 'modified',
            enabled: true,
            checker: {
                args: [{ name: 'minPrice', value: '0' }],
                code: minPriceChecker.code,
            },
            handler: {
                args: [
                    {
                        name: 'automaticSettle',
                        value: 'false',
                    },
                ],
                code: dummyPaymentHandler.code,
            },
            translations: [
                {
                    description: 'modified',
                    id: 'T_1',
                    languageCode: 'en',
                    name: 'No Checker',
                },
            ],
        });
    });

    // https://github.com/vendurehq/vendure/issues/5763
    it('a partial update keeps the checker it does not name', async () => {
        const { updatePaymentMethod } = await adminClient.query(updatePaymentMethodDocument, {
            input: {
                id: 'T_1',
                enabled: true,
            },
        });

        const expectedChecker = {
            args: [{ name: 'minPrice', value: '0' }],
            code: minPriceChecker.code,
        };
        expect(updatePaymentMethod.checker).toEqual(expectedChecker);

        const { paymentMethod } = await adminClient.query(getPaymentMethodDocument, { id: 'T_1' });
        paymentMethodGuard.assertSuccess(paymentMethod);
        expect(paymentMethod.checker).toEqual(expectedChecker);
    });

    it('unset checker', async () => {
        const { updatePaymentMethod } = await adminClient.query(updatePaymentMethodDocument, {
            input: {
                id: 'T_1',
                checker: null,
            },
        });

        expect(updatePaymentMethod.checker).toEqual(null);

        const { paymentMethod } = await adminClient.query(getPaymentMethodDocument, { id: 'T_1' });
        paymentMethodGuard.assertSuccess(paymentMethod);
        expect(paymentMethod.checker).toEqual(null);
    });

    it('paymentMethodEligibilityCheckers', async () => {
        const { paymentMethodEligibilityCheckers } = await adminClient.query(
            getPaymentMethodCheckersDocument,
        );
        expect(paymentMethodEligibilityCheckers).toEqual([
            {
                code: minPriceChecker.code,
                args: [{ name: 'minPrice', type: 'int' }],
            },
        ]);
    });

    it('paymentMethodHandlers', async () => {
        const { paymentMethodHandlers } = await adminClient.query(getPaymentMethodHandlersDocument);
        expect(paymentMethodHandlers).toEqual([
            {
                code: dummyPaymentHandler.code,
                args: [{ name: 'automaticSettle', type: 'boolean' }],
            },
        ]);
    });

    describe('eligibility checks', () => {
        beforeAll(async () => {
            await adminClient.query(createPaymentMethodDocument, {
                input: {
                    code: 'price-check',
                    enabled: true,
                    checker: {
                        code: minPriceChecker.code,
                        arguments: [{ name: 'minPrice', value: '200000' }],
                    },
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'true' }],
                    },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'With Min Price Checker',
                            description: 'Order total must be more than 2k',
                        },
                    ],
                },
            });
            await adminClient.query(createPaymentMethodDocument, {
                input: {
                    code: 'disabled-method',
                    enabled: false,
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'true' }],
                    },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Disabled ones',
                            description: 'This method is disabled',
                        },
                    ],
                },
            });

            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });

            await proceedToArrangingPayment(shopClient);
        });

        it('eligiblePaymentMethods', async () => {
            const { eligiblePaymentMethods } = await shopClient.query(getEligiblePaymentMethodsDocument);
            expect(eligiblePaymentMethods).toEqual([
                {
                    id: 'T_1',
                    code: 'no-checks',
                    isEligible: true,
                    eligibilityMessage: null,
                },
                {
                    id: 'T_2',
                    code: 'price-check',
                    isEligible: false,
                    eligibilityMessage: 'Order total too low',
                },
            ]);
        });

        it('addPaymentToOrder does not allow ineligible method', async () => {
            checkerSpy.mockClear();
            const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
                input: {
                    method: 'price-check',
                    metadata: {},
                },
            });

            orderGuard.assertErrorResult(addPaymentToOrder);

            expect(addPaymentToOrder.errorCode).toBe(ErrorCode.INELIGIBLE_PAYMENT_METHOD_ERROR);
            if ('eligibilityCheckerMessage' in addPaymentToOrder) {
                expect(addPaymentToOrder.eligibilityCheckerMessage).toBe('Order total too low');
            }
            expect(checkerSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('Stores', () => {
        const SECOND_STORE_TOKEN = 'SECOND_STORE_TOKEN';
        const THIRD_STORE_TOKEN = 'THIRD_STORE_TOKEN';

        let secondStoreId: string;

        beforeAll(async () => {
            ({ storeId: secondStoreId } = await createStore(adminClient, {
                code: 'second-store',
                token: SECOND_STORE_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            }));
            await createStore(adminClient, {
                code: 'third-store',
                token: THIRD_STORE_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
        });

        it('creates a PaymentMethod in the second Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { createPaymentMethod } = await adminClient.query(createPaymentMethodDocument, {
                input: {
                    code: 'second-store-method',
                    enabled: true,
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'true' }],
                    },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Second Store method',
                            description: 'This is a test payment method',
                        },
                    ],
                },
            });

            expect(createPaymentMethod.code).toBe('second-store-method');
        });

        it('method is listed in the second Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);

            expect(paymentMethods.totalItems).toBe(1);
            expect(paymentMethods.items[0].code).toBe('second-store-method');
        });

        it('method is not listed in the third Store', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);

            expect(paymentMethods.totalItems).toBe(0);
        });

        it('method is not listed in the default Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);

            expect(paymentMethods.totalItems).toBe(3);
            expect(paymentMethods.items.map(i => i.code).sort()).toEqual([
                'disabled-method',
                'no-checks',
                'price-check',
            ]);
        });

        it('method is listed in a global context', async () => {
            adminClient.setSalesChannelToken(null);
            const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);

            expect(paymentMethods.totalItems).toBe(4);
            expect(paymentMethods.items.map(i => i.code).sort()).toEqual([
                'disabled-method',
                'no-checks',
                'price-check',
                'second-store-method',
            ]);
        });

        // A Store's eligible methods are only those it owns.
        it('eligible payment and shipping methods are only those of the Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            await adminClient.query(createShippingMethodDocument, {
                input: {
                    code: 'second-store-shipping',
                    fulfillmentHandler: manualFulfillmentHandler.code,
                    checker: { code: defaultShippingEligibilityChecker.code, arguments: [] },
                    calculator: {
                        code: defaultShippingCalculator.code,
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'includesTax', value: 'auto' },
                            { name: 'taxRate', value: '0' },
                        ],
                    },
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Second Store shipping', description: '' },
                    ],
                },
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const ctxFor = (token: string) =>
                server.app.get(RequestContextService).create({ apiType: 'shop', salesChannelToken: token });
            const paymentMethodService = server.app.get(PaymentMethodService);
            const shippingMethodService = server.app.get(ShippingMethodService);

            const secondCtx = await ctxFor(SECOND_STORE_TOKEN);
            const eligiblePayment = await paymentMethodService.getEligiblePaymentMethods(
                secondCtx,
                new Order({}),
            );
            expect(eligiblePayment.map(m => m.code)).toEqual(['second-store-method']);
            const activeShipping = await shippingMethodService.getActiveShippingMethods(secondCtx);
            expect(activeShipping.map(m => m.code)).toEqual(['second-store-shipping']);

            const thirdCtx = await ctxFor(THIRD_STORE_TOKEN);
            expect(await paymentMethodService.getEligiblePaymentMethods(thirdCtx, new Order({}))).toEqual([]);
            expect(await shippingMethodService.getActiveShippingMethods(thirdCtx)).toEqual([]);

            // A PaymentMethod is owned by one Store, which decides where it is used
            const paymentMethod = await server.app
                .get(TransactionalConnection)
                .getRepository(secondCtx, PaymentMethod)
                .findOneOrFail({ where: { code: 'second-store-method' } });
            expect(String(paymentMethod.ownerStoreId)).toBe(secondStoreId.replace('T_', ''));
        });

        it('delete from the Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);

            expect(paymentMethods.totalItems).toBe(1);

            const { deletePaymentMethod } = await adminClient.query(deletePaymentMethodDocument, {
                id: paymentMethods.items[0].id,
            });

            expect(deletePaymentMethod.result).toBe(DeletionResult.DELETED);

            const { paymentMethods: checkStore } = await adminClient.query(getPaymentMethodListDocument);
            expect(checkStore.totalItems).toBe(0);

            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { paymentMethods: checkDefault } = await adminClient.query(getPaymentMethodListDocument);
            // The method's owner Store is the second Store, so deleting it there deletes it for good
            expect(checkDefault.totalItems).toBe(3);
        });

        // The method's owner Store decides where it is used, so `force` has no effect
        it('delete from a global context deletes a method of another Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { createPaymentMethod } = await adminClient.query(createPaymentMethodDocument, {
                input: {
                    code: 'second-store-method2',
                    enabled: true,
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'true' }],
                    },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Second Store method 2',
                            description: 'This is a test payment method',
                        },
                    ],
                },
            });

            adminClient.setSalesChannelToken(null);
            const { deletePaymentMethod } = await adminClient.query(deletePaymentMethodDocument, {
                id: createPaymentMethod.id,
            });

            expect(deletePaymentMethod.result).toBe(DeletionResult.DELETED);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);
            expect(paymentMethods.totalItems).toBe(3);
        });
    });

    it('create without description', async () => {
        const { createPaymentMethod } = await adminClient.query(createPaymentMethodDocument, {
            input: {
                code: 'no-description',
                enabled: true,
                handler: {
                    code: dummyPaymentHandler.code,
                    arguments: [{ name: 'automaticSettle', value: 'true' }],
                },
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'No Description',
                    },
                ],
            },
        });

        expect(createPaymentMethod).toEqual({
            id: 'T_6',
            name: 'No Description',
            code: 'no-description',
            description: '',
            enabled: true,
            checker: null,
            handler: {
                args: [
                    {
                        name: 'automaticSettle',
                        value: 'true',
                    },
                ],
                code: 'dummy-payment-handler',
            },
            translations: [
                {
                    description: '',
                    id: 'T_6',
                    languageCode: 'en',
                    name: 'No Description',
                },
            ],
        });
    });

    it('returns only active payment methods', async () => {
        // Cleanup: Remove all existing payment methods
        const { paymentMethods } = await adminClient.query(getPaymentMethodListDocument);
        for (const method of paymentMethods.items) {
            await adminClient.query(deletePaymentMethodDocument, { id: method.id, force: true });
        }

        // Arrange: Create both enabled and disabled payment methods
        await adminClient.query(createPaymentMethodDocument, {
            input: {
                code: 'active-method',
                enabled: true,
                handler: {
                    code: 'dummy-payment-handler',
                    arguments: [{ name: 'automaticSettle', value: 'true' }],
                },
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Active Method',
                        description: 'This is an active method',
                    },
                ],
            },
        });

        await adminClient.query(createPaymentMethodDocument, {
            input: {
                code: 'inactive-method',
                enabled: false,
                handler: {
                    code: 'dummy-payment-handler',
                    arguments: [{ name: 'automaticSettle', value: 'true' }],
                },
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Inactive Method',
                        description: 'This is an inactive method',
                    },
                ],
            },
        });

        // Act: Query active payment methods
        const { activePaymentMethods } = await shopClient.query(activePaymentMethodsQueryDocument);

        // Assert: Ensure only the active payment method is returned
        expect(activePaymentMethods).toHaveLength(1);
        const activeMethod = activePaymentMethods[0];
        activePaymentMethodGuard.assertSuccess(activeMethod);
        expect(activeMethod.code).toBe('active-method');
        expect(activeMethod.name).toBe('Active Method');
        expect(activeMethod.description).toBe('This is an active method');
    });

    describe('cross-Store update protection', () => {
        const STORE_A_TOKEN = 'CROSS_STORE_A_TOKEN';
        const STORE_B_TOKEN = 'CROSS_STORE_B_TOKEN';

        beforeAll(async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            for (const [code, token] of [
                ['cross-Store-a', STORE_A_TOKEN],
                ['cross-Store-b', STORE_B_TOKEN],
            ]) {
                await createStore(adminClient, {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
            }
        });

        // updatePaymentMethod must not modify a PaymentMethod that does not belong to the
        // active Store.
        it('cannot update a PaymentMethod belonging to another Store', async () => {
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { createPaymentMethod } = await adminClient.query(createPaymentMethodDocument, {
                input: {
                    code: 'cross-Store-target',
                    enabled: true,
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'true' }],
                    },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Cross Store target',
                            description: 'original description',
                        },
                    ],
                },
            });
            const targetId = createPaymentMethod.id;

            // Store B does not contain this method; attempting the update from there must fail.
            adminClient.setSalesChannelToken(STORE_B_TOKEN);
            await expect(
                adminClient.query(updatePaymentMethodDocument, {
                    input: {
                        id: targetId,
                        enabled: false,
                        translations: [
                            { languageCode: LanguageCode.en, name: 'Updated', description: 'updated' },
                        ],
                    },
                }),
            ).rejects.toThrow(/No PaymentMethod with the id .* could be found/);

            // The method in Store A must be completely unchanged — the write must not commit.
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { paymentMethod } = await adminClient.query(getPaymentMethodDocument, { id: targetId });
            expect(paymentMethod?.enabled).toBe(true);
            expect(paymentMethod?.name).toBe('Cross Store target');
            expect(paymentMethod?.description).toBe('original description');

            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });
    });
});

export const paymentMethodFragment = graphql(`
    fragment PaymentMethod on PaymentMethod {
        id
        code
        name
        description
        enabled
        checker {
            code
            args {
                name
                value
            }
        }
        handler {
            code
            args {
                name
                value
            }
        }
        translations {
            id
            languageCode
            name
            description
        }
    }
`);

export const createPaymentMethodDocument = graphql(
    `
        mutation CreatePaymentMethod($input: CreatePaymentMethodInput!) {
            createPaymentMethod(input: $input) {
                ...PaymentMethod
            }
        }
    `,
    [paymentMethodFragment],
);

export const updatePaymentMethodDocument = graphql(
    `
        mutation UpdatePaymentMethod($input: UpdatePaymentMethodInput!) {
            updatePaymentMethod(input: $input) {
                ...PaymentMethod
            }
        }
    `,
    [paymentMethodFragment],
);

export const getPaymentMethodHandlersDocument = graphql(`
    query GetPaymentMethodHandlers {
        paymentMethodHandlers {
            code
            args {
                name
                type
            }
        }
    }
`);

export const getPaymentMethodCheckersDocument = graphql(`
    query GetPaymentMethodCheckers {
        paymentMethodEligibilityCheckers {
            code
            args {
                name
                type
            }
        }
    }
`);

export const getPaymentMethodDocument = graphql(
    `
        query GetPaymentMethod($id: ID!) {
            paymentMethod(id: $id) {
                ...PaymentMethod
            }
        }
    `,
    [paymentMethodFragment],
);

export const getPaymentMethodListDocument = graphql(
    `
        query GetPaymentMethodList($options: PaymentMethodListOptions) {
            paymentMethods(options: $options) {
                items {
                    ...PaymentMethod
                }
                totalItems
            }
        }
    `,
    [paymentMethodFragment],
);

export const deletePaymentMethodDocument = graphql(`
    mutation DeletePaymentMethod($id: ID!, $force: Boolean) {
        deletePaymentMethod(id: $id, force: $force) {
            message
            result
        }
    }
`);
