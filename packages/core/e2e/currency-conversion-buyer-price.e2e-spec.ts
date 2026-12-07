import {
    composeStrategy,
    CurrencyCode,
    CurrencyConversionBuyerPriceLayer,
    DefaultProductVariantBuyerPriceStrategy,
    FixedExchangeRateProvider,
    mergeConfig,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql } from './graphql/graphql-shop';
import { updateChannelDocument } from './graphql/shared-definitions';
import { inCurrencyMarket } from './utils/currency-market';

const updateVariantsDocument = adminGraphql(`
    mutation SetCurrencyPrices($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`);

const getAdminStatusDocument = adminGraphql(`
    query GetConvertedAdminStatus($id: ID!) {
        productVariant(id: $id) {
            price
            purchasable {
                isPurchasable
                reason
            }
        }
    }
`);

const getVariantPricesDocument = graphql(`
    query GetConvertedVariantPrices($id: ID!, $quantity: Int) {
        product(id: "T_1") {
            variants {
                id
                price
                purchasable {
                    isPurchasable
                    reason
                }
            }
        }
        buyerPrice(productVariantId: $id, quantity: $quantity) {
            price
            priceWithTax
        }
    }
`);

const addConvertedItemDocument = graphql(`
    mutation AddConvertedItem($productVariantId: ID!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: 2) {
            ... on Order {
                currencyCode
                lines {
                    unitPrice
                    unitPriceWithTax
                }
            }
            ... on ErrorResult {
                errorCode
            }
        }
    }
`);

describe('CurrencyConversionBuyerPriceLayer', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: {
                productVariantBuyerPriceStrategy: composeStrategy(
                    CurrencyConversionBuyerPriceLayer.with({
                        sourceCurrencyCode: CurrencyCode.EUR,
                        exchangeRateProvider: new FixedExchangeRateProvider({ EUR: { CHF: 0.9 } }),
                    }),
                    new DefaultProductVariantBuyerPriceStrategy(),
                ),
            },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        await adminClient.query(updateChannelDocument, {
            input: {
                id: 'T_1',
                availableCurrencyCodes: [
                    CurrencyCode.USD,
                    CurrencyCode.EUR,
                    CurrencyCode.CHF,
                    CurrencyCode.GBP,
                ],
            },
        });
        await adminClient.query(updateVariantsDocument, {
            input: [
                { id: 'T_1', prices: [{ currencyCode: CurrencyCode.EUR, price: 1001 }] },
                {
                    id: 'T_2',
                    prices: [
                        { currencyCode: CurrencyCode.EUR, price: 2000 },
                        { currencyCode: CurrencyCode.CHF, price: 5000 },
                    ],
                },
            ],
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    function getPrices(variantId: string, currencyCode: CurrencyCode) {
        return shopClient.query(
            getVariantPricesDocument,
            { id: variantId, quantity: 1 },
            inCurrencyMarket(currencyCode),
        );
    }

    it('converts the buyer price and leaves the catalog price empty', async () => {
        const { product, buyerPrice } = await getPrices('T_1', CurrencyCode.CHF);

        expect(buyerPrice).toEqual({ price: 901, priceWithTax: 1081 });
        expect(product?.variants.find(v => v.id === 'T_1')).toEqual({
            id: 'T_1',
            price: null,
            purchasable: { isPurchasable: true, reason: null },
        });
    });

    it('prefers a price in the currency of the Market', async () => {
        const { buyerPrice } = await getPrices('T_2', CurrencyCode.CHF);

        expect(buyerPrice?.price).toBe(5000);
    });

    it('gives no price without a price in the source currency', async () => {
        const { buyerPrice } = await getPrices('T_3', CurrencyCode.CHF);
        const { productVariant } = await adminClient.query(
            getAdminStatusDocument,
            { id: 'T_3' },
            inCurrencyMarket(CurrencyCode.CHF),
        );

        expect(buyerPrice).toBeNull();
        expect(productVariant?.purchasable).toEqual({ isPurchasable: false, reason: 'PRICE_MISSING' });
    });

    it('gives no price when the provider has no rate', async () => {
        const { buyerPrice, product } = await getPrices('T_1', CurrencyCode.GBP);

        expect(buyerPrice).toBeNull();
        expect(product?.variants.find(v => v.id === 'T_1')?.purchasable).toEqual({
            isPurchasable: false,
            reason: 'UNAVAILABLE',
        });
    });

    it('prices an order line with the converted price', async () => {
        await shopClient.asAnonymousUser();
        const { addItemToOrder } = await shopClient.query(
            addConvertedItemDocument,
            { productVariantId: 'T_1' },
            inCurrencyMarket(CurrencyCode.CHF),
        );

        expect(addItemToOrder).toEqual({
            currencyCode: CurrencyCode.CHF,
            lines: [{ unitPrice: 901, unitPriceWithTax: 1081 }],
        });
    });
});
