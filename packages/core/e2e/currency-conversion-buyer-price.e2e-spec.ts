import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    AddressBasedTaxZoneStrategy,
    composeStrategy,
    CurrencyCode,
    CurrencyConversionBuyerPriceLayer,
    DefaultProductVariantBuyerPriceStrategy,
    FixedExchangeRateProvider,
    mergeConfig,
} from '@vendure/core';
import { createMarket, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql } from './graphql/graphql-shop';
import {
    addManualPaymentDocument,
    adminTransitionToStateDocument,
    getCustomerListDocument,
} from './graphql/shared-definitions';
import { currencyMarketCode, inCurrencyMarket } from './utils/currency-market';
import { updateDefaultMarket, updateMarketDocument } from './utils/store-catalog-listing';

const updateVariantsDocument = adminGraphql(`
    mutation SetCurrencyPrices($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`);

const priceListsDocument = adminGraphql(`
    query ConvertedPriceLists {
        priceLists {
            items {
                id
                code
                isBase
            }
        }
    }
`);

const updatePriceListDocument = adminGraphql(`
    mutation SetConvertedPriceListTax($input: UpdatePriceListInput!) {
        updatePriceList(input: $input) {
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

const createDraftOrderDocument = adminGraphql(`
    mutation CreateConvertedDraftOrder {
        createDraftOrder {
            id
        }
    }
`);

const setDraftCustomerDocument = adminGraphql(`
    mutation SetConvertedDraftCustomer($orderId: ID!, $customerId: ID!) {
        setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
            __typename
        }
    }
`);

const addDraftItemDocument = adminGraphql(`
    mutation AddConvertedDraftItem($orderId: ID!) {
        addItemToDraftOrder(orderId: $orderId, input: { productVariantId: "T_1", quantity: 1 }) {
            __typename
        }
    }
`);

const setDraftShippingDocument = adminGraphql(`
    mutation SetConvertedDraftShipping($orderId: ID!) {
        setDraftOrderShippingAddress(orderId: $orderId, input: { streetLine1: "1", countryCode: "AU" }) {
            id
        }
        setDraftOrderShippingMethod(orderId: $orderId, shippingMethods: [{ shippingMethodId: "T_1" }]) {
            __typename
        }
    }
`);

const modifyAddressDocument = adminGraphql(`
    mutation ModifyConvertedOrder($orderId: ID!) {
        modifyOrder(
            input: {
                orderId: $orderId
                dryRun: true
                addItems: [{ productVariantId: "T_1", quantity: 1 }]
                updateShippingAddress: { countryCode: "GB" }
            }
        ) {
            ... on Order {
                lines {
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
            // So that the shipping address changes the tax Zone of an Order
            taxOptions: { taxZoneStrategy: new AddressBasedTaxZoneStrategy() },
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

    const marketIds = new Map<CurrencyCode, string>();

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // A Market has one currency, so each extra currency is a Market of the default Store
        for (const currencyCode of [CurrencyCode.EUR, CurrencyCode.CHF, CurrencyCode.GBP]) {
            const market = await createMarket(adminClient, {
                storeId: 'T_1',
                code: currencyMarketCode(currencyCode),
                currencyCode,
                defaultTaxZoneId: 'T_2',
                defaultShippingZoneId: 'T_2',
            });
            marketIds.set(currencyCode, market.id);
        }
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

    it('uses the new tax Zone when modifyOrder changes the shipping address', async () => {
        // The prices include tax in every Market of the Store
        await updateDefaultMarket(adminClient, 'T_1', { pricesIncludeTax: true });
        for (const marketId of marketIds.values()) {
            await adminClient.query(updateMarketDocument, {
                input: { id: marketId, pricesIncludeTax: true },
            });
        }
        // The prices of the variants are set in the global default lists, which have their own setting
        const { priceLists } = await adminClient.query(priceListsDocument);
        for (const list of priceLists.items.filter(l => !l.isBase)) {
            await adminClient.query(updatePriceListDocument, {
                input: { id: list.id, pricesIncludeTax: true },
            });
        }
        // With tax-inclusive prices, taking the tax out before the conversion rounds differently
        await adminClient.query(updateVariantsDocument, {
            input: [{ id: 'T_1', prices: [{ currencyCode: CurrencyCode.EUR, price: 1010 }] }],
        });
        const chf = inCurrencyMarket(CurrencyCode.CHF);
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 1 } });
        const { createDraftOrder } = await adminClient.query(createDraftOrderDocument, {}, chf);
        const orderId = createDraftOrder.id;
        await adminClient.query(
            setDraftCustomerDocument,
            { orderId, customerId: customers.items[0].id },
            chf,
        );
        await adminClient.query(addDraftItemDocument, { orderId }, chf);
        await adminClient.query(setDraftShippingDocument, { orderId }, chf);
        await adminClient.query(
            adminTransitionToStateDocument,
            { id: orderId, state: 'ArrangingPayment' },
            chf,
        );
        await adminClient.query(
            addManualPaymentDocument,
            { input: { orderId, method: 'manual', metadata: {}, transactionId: 'converted' } },
            chf,
        );
        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' }, chf);

        const { modifyOrder } = await adminClient.query(modifyAddressDocument, { orderId }, chf);

        // 1010 * 0.9 = 909, tax included, as in the default tax Zone
        expect(modifyOrder).toEqual({ lines: [{ unitPriceWithTax: 909 }] });
    });
});
