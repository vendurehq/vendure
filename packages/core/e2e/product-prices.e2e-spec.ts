/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreGlobalCatalog } from '@vendure/common/lib/generated-types';
import {
    createErrorResultGuard,
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    createProductDocument,
    createProductVariantsDocument,
    getProductWithVariantsDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    adjustItemQuantityDocument,
    getActiveOrderDocument,
    setOrderMarketDocument,
    testOrderFragment,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { currencyMarketCode, inCurrencyMarket } from './utils/currency-market';
import {
    listProductsInStores,
    updateDefaultMarket,
    updateStoreDocument,
} from './utils/store-catalog-listing';

// `input` is a list type. GraphQL input coercion accepts a single object where a list is expected.
const asList = <T>(input: T) => input as unknown as T[];

describe('Product prices', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());

    let multiPriceProduct: ResultOf<typeof createProductDocument>['createProduct'];
    let multiPriceVariant: NonNullable<
        ResultOf<typeof createProductVariantsDocument>['createProductVariants'][number]
    >;

    const orderResultGuard: ErrorResultGuard<
        FragmentOf<typeof testOrderFragment> | FragmentOf<typeof updatedOrderFragment>
    > = createErrorResultGuard(input => !!input.lines);

    beforeAll(async () => {
        await server.init({
            initialData,
            customerCount: 1,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        for (const currencyCode of [CurrencyCode.GBP, CurrencyCode.EUR]) {
            await createMarket(adminClient, {
                storeId: 'T_1',
                code: currencyMarketCode(currencyCode),
                currencyCode,
                defaultTaxZoneId: 'T_1',
                defaultShippingZoneId: 'T_1',
            });
        }
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Cactus',
                        slug: 'cactus',
                        description: 'A prickly plant',
                    },
                ],
            },
        });
        multiPriceProduct = createProduct;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('create ProductVariant creates price in default Market currency', async () => {
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: multiPriceProduct.id,
                    sku: 'CACTUS-1',
                    optionIds: [],
                    translations: [{ languageCode: LanguageCode.de, name: 'Cactus' }],
                    price: 1000,
                },
            ],
        });

        expect(createProductVariants.length).toBe(1);
        expect(createProductVariants[0]?.prices).toEqual([
            {
                currencyCode: CurrencyCode.USD,
                price: 1000,
            },
        ]);
        multiPriceVariant = createProductVariants[0]!;
    });

    it(
        'updating ProductVariant with price in unavailable currency throws',
        assertThrowsWithMessage(async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: asList({
                    id: multiPriceVariant.id,
                    prices: [
                        {
                            currencyCode: CurrencyCode.JPY,
                            price: 100000,
                        },
                    ],
                }),
            });
        }, 'The currency "JPY" is not available in the current Store'),
    );

    it('updates ProductVariant with multiple prices', async () => {
        await adminClient.query(updateProductVariantsDocument, {
            input: asList({
                id: multiPriceVariant.id,
                prices: [
                    { currencyCode: CurrencyCode.USD, price: 1200 },
                    { currencyCode: CurrencyCode.GBP, price: 900 },
                    { currencyCode: CurrencyCode.EUR, price: 1100 },
                ],
            }),
        });

        const { product } = await adminClient.query(getProductWithVariantsDocument, {
            id: multiPriceProduct.id,
        });

        expect(product?.variants[0]?.prices.sort((a, b) => a.price - b.price)).toEqual([
            { currencyCode: CurrencyCode.GBP, price: 900 },
            { currencyCode: CurrencyCode.EUR, price: 1100 },
            { currencyCode: CurrencyCode.USD, price: 1200 },
        ]);
    });

    it('deletes a price in a non-default currency', async () => {
        await adminClient.query(updateProductVariantsDocument, {
            input: asList({
                id: multiPriceVariant.id,
                prices: [{ currencyCode: CurrencyCode.EUR, price: 1100, delete: true }],
            }),
        });

        const { product } = await adminClient.query(getProductWithVariantsDocument, {
            id: multiPriceProduct.id,
        });

        expect(product?.variants[0]?.prices.sort((a, b) => a.price - b.price)).toEqual([
            { currencyCode: CurrencyCode.GBP, price: 900 },
            { currencyCode: CurrencyCode.USD, price: 1200 },
        ]);
    });

    describe('price selection by currency', () => {
        it('defaults to default Market currency', async () => {
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: multiPriceProduct.id,
            });

            expect(product?.variants[0]?.price).toEqual(1200);
            expect(product?.variants[0]?.priceWithTax).toEqual(1200 * 1.2);
            expect(product?.variants[0]?.currencyCode).toEqual(CurrencyCode.USD);
        });

        it('uses the Market header to select currency', async () => {
            const { product } = await adminClient.query(
                getProductWithVariantsDocument,
                {
                    id: multiPriceProduct.id,
                },
                inCurrencyMarket('GBP'),
            );

            expect(product?.variants[0]?.price).toEqual(900);
            expect(product?.variants[0]?.priceWithTax).toEqual(900 * 1.2);
            expect(product?.variants[0]?.currencyCode).toEqual(CurrencyCode.GBP);
        });

        it('accepts a currency code in the query string which is the currency of the Market', async () => {
            const { product } = await adminClient.query(
                getProductWithVariantsDocument,
                { id: multiPriceProduct.id },
                { ...inCurrencyMarket('GBP'), currencyCode: 'GBP' },
            );

            expect(product?.variants[0]?.currencyCode).toEqual(CurrencyCode.GBP);
        });

        it(
            'throws if the currency code in the query string is not the currency of the Market',
            assertThrowsWithMessage(async () => {
                await adminClient.query(
                    getProductWithVariantsDocument,
                    {
                        id: multiPriceProduct.id,
                    },
                    { currencyCode: 'JPY' },
                );
            }, 'The currency "JPY" was requested, but the Market of the request uses "USD"'),
        );
    });

    describe('changing the Market of an Order', () => {
        beforeAll(async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: [
                    {
                        id: 'T_1',
                        prices: [
                            { currencyCode: CurrencyCode.USD, price: 1000 },
                            { currencyCode: CurrencyCode.GBP, price: 900 },
                            { currencyCode: CurrencyCode.EUR, price: 1100 },
                        ],
                    },
                    {
                        id: 'T_2',
                        prices: [
                            { currencyCode: CurrencyCode.USD, price: 2000 },
                            { currencyCode: CurrencyCode.GBP, price: 1900 },
                            { currencyCode: CurrencyCode.EUR, price: 2100 },
                        ],
                    },
                    {
                        id: 'T_3',
                        prices: [
                            { currencyCode: CurrencyCode.USD, price: 3000 },
                            { currencyCode: CurrencyCode.GBP, price: 2900 },
                            { currencyCode: CurrencyCode.EUR, price: 3100 },
                        ],
                    },
                ],
            });
        });

        it('create order in default currency', async () => {
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });

            const { activeOrder } = await shopClient.query(getActiveOrderDocument);

            expect(activeOrder?.lines[0]?.unitPrice).toBe(1000);
            expect(activeOrder?.lines[0]?.unitPriceWithTax).toBe(1200);
            expect(activeOrder?.lines[1]?.unitPrice).toBe(2000);
            expect(activeOrder?.lines[1]?.unitPriceWithTax).toBe(2400);
            expect(activeOrder?.currencyCode).toBe(CurrencyCode.USD);
        });

        it(
            'updating an order in an unsupported currency throws',
            assertThrowsWithMessage(async () => {
                await shopClient.query(
                    addItemToOrderDocument,
                    {
                        productVariantId: 'T_1',
                        quantity: 1,
                    },
                    { currencyCode: 'JPY' },
                );
            }, 'The currency "JPY" was requested, but the Market of the request uses "USD"'),
        );

        it('keeps the Market of the order when a line is updated in a request in another Market', async () => {
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            const { adjustOrderLine } = await shopClient.query(
                adjustItemQuantityDocument,
                {
                    orderLineId: activeOrder!.lines[0]?.id,
                    quantity: 2,
                },
                inCurrencyMarket('GBP'),
            );

            orderResultGuard.assertSuccess(adjustOrderLine);

            expect(adjustOrderLine?.lines[0]?.unitPrice).toBe(1000);
            expect(adjustOrderLine?.lines[1]?.unitPrice).toBe(2000);
            expect(adjustOrderLine.currencyCode).toBe('USD');
        });

        it('setOrderMarket prices all lines in the currency of the new Market', async () => {
            const { setOrderMarket } = await shopClient.query(setOrderMarketDocument, {
                marketCode: currencyMarketCode('GBP'),
            });
            orderResultGuard.assertSuccess(setOrderMarket);
            expect(setOrderMarket.currencyCode).toBe('GBP');

            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            expect(activeOrder?.lines[0]?.unitPrice).toBe(900);
            expect(activeOrder?.lines[0]?.unitPriceWithTax).toBe(1080);
            expect(activeOrder?.lines[1]?.unitPrice).toBe(1900);
            expect(activeOrder?.lines[1]?.unitPriceWithTax).toBe(2280);
        });

        it('a line added after setOrderMarket is priced in the new Market', async () => {
            await shopClient.query(setOrderMarketDocument, { marketCode: currencyMarketCode('EUR') });
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_3',
                quantity: 1,
            });

            orderResultGuard.assertSuccess(addItemToOrder);
            expect(addItemToOrder.currencyCode).toBe('EUR');
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            expect(activeOrder?.lines.map(l => [l.unitPrice, l.unitPriceWithTax])).toEqual([
                [1100, 1320],
                [2100, 2520],
                [3100, 3720],
            ]);
        });
    });

    // Each Store has its own base prices: assigning a variant copies its price, and later changes
    // in one Store, or to the global price, leave the others as they are.
    describe('the base prices of each Store', () => {
        const SECOND_STORE_TOKEN = 'second_store_token';
        const THIRD_STORE_TOKEN = 'third_store_token';
        const pricesIn = async (token: string) => {
            adminClient.setSalesChannelToken(token);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: multiPriceProduct.id,
            });
            return product?.variants.find(v => v.id === multiPriceVariant.id)?.prices;
        };

        beforeAll(async () => {
            for (const [code, token] of [
                ['second-store', SECOND_STORE_TOKEN],
                ['third-store', THIRD_STORE_TOKEN],
            ]) {
                const { storeId } = await createStore(adminClient, {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
                await listProductsInStores(adminClient, [multiPriceProduct.id], [storeId]);
            }
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        it('assigning a variant writes its price, with tax, to the base list of the Store', async () => {
            expect(await pricesIn(SECOND_STORE_TOKEN)).toEqual([
                { currencyCode: CurrencyCode.GBP, price: 1440 },
            ]);
            expect(await pricesIn(THIRD_STORE_TOKEN)).toEqual([
                { currencyCode: CurrencyCode.GBP, price: 1440 },
            ]);
        });

        it('a price set in one Store leaves the other Stores and the global price unchanged', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            await adminClient.query(updateProductVariantsDocument, {
                input: asList({
                    id: multiPriceVariant.id,
                    prices: [{ currencyCode: CurrencyCode.GBP, price: 4242 }],
                }),
            });

            expect(await pricesIn(THIRD_STORE_TOKEN)).toEqual([
                { currencyCode: CurrencyCode.GBP, price: 4242 },
            ]);
            expect(await pricesIn(SECOND_STORE_TOKEN)).toEqual([
                { currencyCode: CurrencyCode.GBP, price: 1440 },
            ]);
            expect(await pricesIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual([
                { currencyCode: CurrencyCode.USD, price: 1200 },
                { currencyCode: CurrencyCode.GBP, price: 900 },
            ]);
        });

        it('a global price deleted in one currency leaves the other currencies and the Stores', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { updateProductVariants } = await adminClient.query(updateProductVariantsDocument, {
                input: asList({
                    id: multiPriceVariant.id,
                    prices: [{ currencyCode: CurrencyCode.GBP, price: 900, delete: true }],
                }),
            });

            expect(updateProductVariants[0]?.prices).toEqual([
                { currencyCode: CurrencyCode.USD, price: 1200 },
            ]);
            expect(await pricesIn(SECOND_STORE_TOKEN)).toEqual([
                { currencyCode: CurrencyCode.GBP, price: 1440 },
            ]);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        // The global default lists stay in their currency, as other Stores may still sell in it
        it('a currency change of the default Market leaves the global prices of a Store in the old currency', async () => {
            const { storeId } = await createStore(adminClient, {
                code: 'usd-all-store',
                token: 'usd-all-store',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            await adminClient.query(updateStoreDocument, {
                input: { id: storeId, globalCatalog: StoreGlobalCatalog.ALL },
            });
            // The imported products are global, so a Store with the whole global catalog reads them
            const globalProduct = { id: 'T_1' };
            const globalVariant = { id: 'T_1' };
            const priceIn = async (token: string) => {
                adminClient.setSalesChannelToken(token);
                const { product } = await adminClient.query(getProductWithVariantsDocument, {
                    id: globalProduct.id,
                });
                return product?.variants.find(v => v.id === globalVariant.id)?.price;
            };
            // The imported global price of the first variant
            expect(await priceIn('usd-all-store')).toBe(129900);

            // The default Store has Orders, so another Store changes its currency
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const switching = await createStore(adminClient, {
                code: 'usd-switch-store',
                token: 'usd-switch-store',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            adminClient.setSalesChannelToken(null);
            await updateDefaultMarket(adminClient, switching.storeId, { currencyCode: CurrencyCode.EUR });

            expect(await priceIn('usd-all-store')).toBe(129900);
            expect(await pricesIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toContainEqual({
                currencyCode: CurrencyCode.USD,
                price: 1200,
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });
    });
});
