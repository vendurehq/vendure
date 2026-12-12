/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { OrderService, RequestContextService, TransactionalConnection } from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ResultOf } from './graphql/graphql-admin';
import { graphql, FragmentOf as ShopFragmentOf } from './graphql/graphql-shop';
import {
    getCustomerListDocument,
    getOrdersListDocument,
    getProductWithVariantsDocument,
    updateAssetDocument,
    updateProductDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveOrderDocument,
    getOrderShopDocument,
    testOrderFragment,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { listProductsInStores } from './utils/store-catalog-listing';

describe('Store-aware orders', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const SECOND_STORE_TOKEN = 'second_store_token';
    const THIRD_STORE_TOKEN = 'third_store_token';
    let customerUser: ResultOf<typeof getCustomerListDocument>['customers']['items'][number];
    let product1: ResultOf<typeof getProductWithVariantsDocument>['product'];
    let product2: ResultOf<typeof getProductWithVariantsDocument>['product'];
    let order1Id: string;
    let order2Id: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { take: 1 },
        });
        customerUser = customers.items[0];
        await shopClient.asUserWithCredentials(customerUser.emailAddress, 'test');

        const { storeId: secondStoreId } = await createStore(adminClient, {
            code: 'second-store',
            token: SECOND_STORE_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });

        const { storeId: thirdStoreId } = await createStore(adminClient, {
            code: 'third-store',
            token: THIRD_STORE_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });

        // Variants have a price, so they are read in a Store
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        product1 = (
            await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_1',
            })
        ).product!;
        product2 = (
            await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_2',
            })
        ).product!;
        adminClient.setSalesChannelToken(null);

        await listProductsInStores(adminClient, [product1.id], [secondStoreId]);
        await listProductsInStores(adminClient, [product2.id], [thirdStoreId]);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    type UpdatedOrderFragment = ShopFragmentOf<typeof updatedOrderFragment>;
    const orderResultGuard: ErrorResultGuard<UpdatedOrderFragment> = createErrorResultGuard(
        input => !!input.lines,
    );

    type TestOrderFragment = ShopFragmentOf<typeof testOrderFragment>;
    const activeOrderGuard: ErrorResultGuard<TestOrderFragment> = createErrorResultGuard(
        input => !!input.lines,
    );

    it('creates order on current Store', async () => {
        shopClient.setSalesChannelToken(SECOND_STORE_TOKEN);
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: product1!.variants[0].id,
            quantity: 1,
        });
        orderResultGuard.assertSuccess(addItemToOrder);

        expect(addItemToOrder.lines.length).toBe(1);
        expect(addItemToOrder.lines[0].quantity).toBe(1);
        expect(addItemToOrder.lines[0].productVariant.id).toBe(product1!.variants[0].id);

        order1Id = addItemToOrder.id;
    });

    it('sets active order to null when switching Store', async () => {
        shopClient.setSalesChannelToken(THIRD_STORE_TOKEN);
        const result = await shopClient.query(getActiveOrderDocument);
        expect(result.activeOrder).toBeNull();
    });

    it('creates new order on current Store when already active order on other Store', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: product2!.variants[0].id,
            quantity: 1,
        });
        orderResultGuard.assertSuccess(addItemToOrder);

        expect(addItemToOrder.lines.length).toBe(1);
        expect(addItemToOrder.lines[0].quantity).toBe(1);
        expect(addItemToOrder.lines[0].productVariant.id).toBe(product2!.variants[0].id);

        order2Id = addItemToOrder.id;
    });

    it('goes back to most recent active order when switching Store', async () => {
        shopClient.setSalesChannelToken(SECOND_STORE_TOKEN);
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        activeOrderGuard.assertSuccess(activeOrder);
        expect(activeOrder.id).toBe(order1Id);
    });

    it('returns null when requesting order from other Store', async () => {
        const result = await shopClient.query(getOrderShopDocument, {
            id: order2Id,
        });
        expect(result.order).toBeNull();
    });

    it('returns order when requesting order from correct Store', async () => {
        const result = await shopClient.query(getOrderShopDocument, {
            id: order1Id,
        });
        expect(result.order!.id).toBe(order1Id);
    });

    it('returns all orders in a global context', async () => {
        adminClient.setSalesChannelToken(null);
        const result = await adminClient.query(getOrdersListDocument);
        expect(result.orders.items.map(o => o.id).sort()).toEqual([order1Id, order2Id]);
    });

    it('returns only Store specific orders when on other than default Store', async () => {
        adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
        const result = await adminClient.query(getOrdersListDocument);
        expect(result.orders.items.map(o => o.id)).toEqual([order1Id]);
    });

    it('loads the translations and the Store prices of the variants on the order lines', async () => {
        if (!product1) {
            throw new Error('The product was not loaded');
        }
        const [variant1, variant2] = product1.variants;
        adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                { id: variant1.id, prices: [{ currencyCode: CurrencyCode.GBP, price: 1111 }] },
                { id: variant2.id, prices: [{ currencyCode: CurrencyCode.GBP, price: 2222 }] },
            ],
        });
        // The result of the update lists the variants, which need a Store for their prices
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await adminClient.query(updateProductDocument, {
            input: {
                id: product1.id,
                translations: [
                    { languageCode: LanguageCode.de, name: 'Laptop DE', slug: 'laptop-de', description: '' },
                ],
            },
        });
        await adminClient.query(updateProductVariantsDocument, {
            input: [variant1, variant2].map(variant => ({
                id: variant.id,
                translations: [{ languageCode: LanguageCode.de, name: `${variant.name} DE` }],
            })),
        });

        shopClient.setSalesChannelToken(SECOND_STORE_TOKEN);
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: variant2.id,
            quantity: 1,
        });
        orderResultGuard.assertSuccess(addItemToOrder);
        const { activeOrder: orderInEnglish } = await shopClient.query(getOrderLineVariantsDocument);
        const assetId = orderInEnglish?.lines[0].featuredAsset?.id;
        if (!assetId) {
            throw new Error('The order line has no featured asset');
        }
        await adminClient.query(updateAssetDocument, {
            input: {
                id: assetId,
                translations: [{ languageCode: LanguageCode.de, name: 'Laptop Bild' }],
            },
        });

        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        const previousLogger = dataSource.logger;
        const statements: string[] = [];
        const capturingLogger = Object.create(previousLogger);
        capturingLogger.logQuery = (query: string) => statements.push(query);
        dataSource.logger = capturingLogger;
        let activeOrder: ResultOf<typeof getOrderLineVariantsDocument>['activeOrder'];
        try {
            ({ activeOrder } = await shopClient.query(
                getOrderLineVariantsDocument,
                {},
                { languageCode: LanguageCode.de },
            ));
        } finally {
            dataSource.logger = previousLogger;
        }
        expect(statements.some(sql => sql.includes('product_variant_translation'))).toBe(true);
        expect(
            statements.filter(
                sql => sql.includes('product_variant_price') && sql.includes('product_variant_translation'),
            ),
        ).toEqual([]);
        expect(
            activeOrder?.lines
                .map(line => ({
                    variantId: line.productVariant.id,
                    variantName: line.productVariant.name,
                    productName: line.productVariant.product.name,
                    assetName: line.featuredAsset?.name,
                    priceWithTax: line.productVariant.priceWithTax,
                }))
                .sort((a, b) => a.variantId.localeCompare(b.variantId)),
        ).toEqual([
            {
                variantId: variant1.id,
                variantName: `${variant1.name} DE`,
                productName: 'Laptop DE',
                assetName: 'Laptop Bild',
                priceWithTax: 1111,
            },
            {
                variantId: variant2.id,
                variantName: `${variant2.name} DE`,
                productName: 'Laptop DE',
                assetName: 'Laptop Bild',
                priceWithTax: 2222,
            },
        ]);

        const ctx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: SECOND_STORE_TOKEN });
        const order = await server.app
            .get(OrderService)
            .findOneByCode(ctx, activeOrder?.code ?? '', [
                'lines',
                'lines.productVariant',
                'lines.productVariant.product',
            ]);
        expect(
            order?.lines.map(line =>
                line.productVariant.product.translations.map(translation => translation.languageCode).sort(),
            ),
        ).toEqual([
            [LanguageCode.de, LanguageCode.en],
            [LanguageCode.de, LanguageCode.en],
        ]);
    });
});

const getOrderLineVariantsDocument = graphql(`
    query GetOrderLineVariants {
        activeOrder {
            code
            lines {
                featuredAsset {
                    id
                    name
                }
                productVariant {
                    id
                    name
                    priceWithTax
                    product {
                        name
                    }
                }
            }
        }
    }
`);
