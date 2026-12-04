/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { OrderService, RequestContextService, TransactionalConnection } from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { ResultOf } from './graphql/graphql-admin';
import { graphql, FragmentOf as ShopFragmentOf } from './graphql/graphql-shop';
import {
    assignProductToChannelDocument,
    createChannelDocument,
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

describe('Channelaware orders', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const SECOND_CHANNEL_TOKEN = 'second_channel_token';
    const THIRD_CHANNEL_TOKEN = 'third_channel_token';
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

        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { take: 1 },
        });
        customerUser = customers.items[0];
        await shopClient.asUserWithCredentials(customerUser.emailAddress, 'test');

        await adminClient.query(createChannelDocument, {
            input: {
                code: 'second-channel',
                token: SECOND_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });

        await adminClient.query(createChannelDocument, {
            input: {
                code: 'third-channel',
                token: THIRD_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });

        product1 = (
            await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_1',
            })
        ).product!;

        await adminClient.query(assignProductToChannelDocument, {
            input: {
                channelId: 'T_2',
                productIds: [product1.id],
            },
        });

        product2 = (
            await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_2',
            })
        ).product!;

        await adminClient.query(assignProductToChannelDocument, {
            input: {
                channelId: 'T_3',
                productIds: [product2.id],
            },
        });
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

    it('creates order on current channel', async () => {
        shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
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

    it('sets active order to null when switching channel', async () => {
        shopClient.setChannelToken(THIRD_CHANNEL_TOKEN);
        const result = await shopClient.query(getActiveOrderDocument);
        expect(result.activeOrder).toBeNull();
    });

    it('creates new order on current channel when already active order on other channel', async () => {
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

    it('goes back to most recent active order when switching channel', async () => {
        shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        activeOrderGuard.assertSuccess(activeOrder);
        expect(activeOrder.id).toBe(order1Id);
    });

    it('returns null when requesting order from other channel', async () => {
        const result = await shopClient.query(getOrderShopDocument, {
            id: order2Id,
        });
        expect(result.order).toBeNull();
    });

    it('returns order when requesting order from correct channel', async () => {
        const result = await shopClient.query(getOrderShopDocument, {
            id: order1Id,
        });
        expect(result.order!.id).toBe(order1Id);
    });

    it('returns all orders on default channel', async () => {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const result = await adminClient.query(getOrdersListDocument);
        expect(result.orders.items.map(o => o.id).sort()).toEqual([order1Id, order2Id]);
    });

    it('returns only channel specific orders when on other than default channel', async () => {
        adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
        const result = await adminClient.query(getOrdersListDocument);
        expect(result.orders.items.map(o => o.id)).toEqual([order1Id]);
    });

    it('loads the translations and the Channel prices of the variants on the order lines', async () => {
        if (!product1) {
            throw new Error('The product was not loaded');
        }
        const [variant1, variant2] = product1.variants;
        adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                { id: variant1.id, prices: [{ currencyCode: CurrencyCode.GBP, price: 1111 }] },
                { id: variant2.id, prices: [{ currencyCode: CurrencyCode.GBP, price: 2222 }] },
            ],
        });
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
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

        shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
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
            .create({ apiType: 'admin', channelOrToken: SECOND_CHANNEL_TOKEN });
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
