import {
    CurrencyCode,
    DeletionResult,
    GlobalFlag,
    LanguageCode,
    Permission,
    SortOrder,
} from '@vendure/common/lib/generated-types';
import {
    ProductOption,
    ProductVariant,
    ProductVariantService,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import type { ErrorResultGuard } from '@vendure/testing';
import { createErrorResultGuard, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import { fail } from 'assert';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FragmentOf, ResultOf } from './graphql/graphql-admin';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { channelFragment, productVariantFragment } from './graphql/fragments-admin';
import { graphql } from './graphql/graphql-admin';
import {
    addOptionGroupToProductDocument,
    assignProductOptionGroupsToChannelDocument,
    assignProductToChannelDocument,
    assignProductVariantToChannelDocument,
    createAdministratorDocument,
    createAssetsDocument,
    createChannelDocument,
    createProductDocument,
    createProductOptionGroupDocument,
    createProductVariantsDocument,
    createRoleDocument,
    deleteProductDocument,
    deleteProductOptionGroupDocument,
    deleteProductVariantDocument,
    deleteProductVariantsDocument,
    getChannelsDocument,
    getProductVariantListDocument,
    getProductWithVariantsDocument,
    removeProductFromChannelDocument,
    removeProductVariantFromChannelDocument,
    updateChannelDocument,
    updateProductDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

describe('ChannelAware Products and ProductVariants', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const SECOND_CHANNEL_TOKEN = 'second_channel_token';
    const THIRD_CHANNEL_TOKEN = 'third_channel_token';

    let secondChannelAdminRole: ResultOf<typeof createRoleDocument>['createRole'];
    const orderResultGuard: ErrorResultGuard<{ lines: Array<{ id: string }> }> = createErrorResultGuard(
        input => !!input.lines,
    );
    const productGuard: ErrorResultGuard<
        NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>
    > = createErrorResultGuard(input => !!input.id);
    const productVariantGuard: ErrorResultGuard<FragmentOf<typeof productVariantFragment>> =
        createErrorResultGuard(input => !!input.id);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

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
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });

        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                description: 'second channel admin',
                code: 'second-channel-admin',
                channelIds: ['T_2'],
                permissions: [
                    Permission.ReadCatalog,
                    Permission.ReadSettings,
                    Permission.ReadAdministrator,
                    Permission.CreateAdministrator,
                    Permission.UpdateAdministrator,
                ],
            },
        });
        secondChannelAdminRole = createRole;

        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Admin',
                lastName: 'Two',
                emailAddress: 'admin2@test.com',
                password: 'test',
                roleIds: [secondChannelAdminRole.id],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('assigning Product to Channels', () => {
        let product1: NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_1',
            });
            productGuard.assertSuccess(product);
            product1 = product;
        });

        it(
            'throws if attempting to assign Product to channel to which the admin has no access',
            assertThrowsWithMessage(async () => {
                await adminClient.asUserWithCredentials('admin2@test.com', 'test');
                await adminClient.query(assignProductToChannelDocument, {
                    input: {
                        channelId: 'T_3',
                        productIds: [product1.id],
                    },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it('assigns Product to Channel and applies price factor', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const PRICE_FACTOR = 0.5;
            await adminClient.asSuperAdmin();
            const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: 'T_2',
                    productIds: [product1.id],
                    priceFactor: PRICE_FACTOR,
                },
            });

            expect(assignProductsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2']);
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });
            productGuard.assertSuccess(product);

            expect(product.variants.map(v => v.price)).toEqual(
                product1.variants.map(v => Math.round(v.price * PRICE_FACTOR)),
            );
            // Second Channel is configured to include taxes in price, so they should be the same.
            expect(product.variants.map(v => v.priceWithTax)).toEqual(
                product1.variants.map(v => Math.round(v.priceWithTax * PRICE_FACTOR)),
            );
            // Second Channel has the default currency of GBP, so the prices should be the same.
            expect(product.variants.map(v => v.currencyCode)).toEqual(['GBP', 'GBP', 'GBP', 'GBP']);
        });

        it('ProductVariant.channels includes all Channels from default Channel', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });

            expect(product?.variants[0].channels.map(c => c.id)).toEqual(['T_1', 'T_2']);
        });

        it('ProductVariant.channels includes only current Channel from non-default Channel', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });

            expect(product?.variants[0].channels.map(c => c.id)).toEqual(['T_2']);
        });

        it('does not assign Product to same channel twice', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: 'T_2',
                    productIds: [product1.id],
                },
            });

            expect(assignProductsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2']);
        });

        // https://github.com/vendurehq/vendure/issues/4614
        it('assigns Product without variants to Channel', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.asSuperAdmin();

            // Create a product with no variants
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Product Without Variants',
                            slug: 'product-without-variants',
                            description: '',
                        },
                    ],
                },
            });

            expect(createProduct.variants).toEqual([]);

            // Assign the variant-less product to the second channel
            const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: 'T_2',
                    productIds: [createProduct.id],
                },
            });

            expect(assignProductsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2']);

            // Verify the product is visible from the second channel
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: createProduct.id,
            });
            productGuard.assertSuccess(product);
            expect(product.id).toBe(createProduct.id);
            expect(product.name).toBe('Product Without Variants');
        });

        it(
            'throws if attempting to remove Product from default Channel',
            assertThrowsWithMessage(async () => {
                await adminClient.query(removeProductFromChannelDocument, {
                    input: {
                        productIds: [product1.id],
                        channelId: 'T_1',
                    },
                });
            }, 'Items cannot be removed from the default Channel'),
        );

        it('removes Product from Channel', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { removeProductsFromChannel } = await adminClient.query(removeProductFromChannelDocument, {
                input: {
                    productIds: [product1.id],
                    channelId: 'T_2',
                },
            });

            expect(removeProductsFromChannel[0].channels.map(c => c.id)).toEqual(['T_1']);
        });

        // https://github.com/vendurehq/vendure/issues/2716
        it('querying an Order with a variant that was since removed from the channel', async () => {
            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: 'T_2',
                    productIds: [product1.id],
                    priceFactor: 1,
                },
            });

            // Create an order in the second channel with the variant just assigned
            shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: product1.variants[0].id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);

            // Now remove that variant from the second channel
            await adminClient.query(removeProductFromChannelDocument, {
                input: {
                    productIds: [product1.id],
                    channelId: 'T_2',
                },
            });

            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);

            // If no price fields are requested on the ProductVariant, then the query will
            // succeed even if the ProductVariant is no longer assigned to the channel.
            const GET_ORDER_WITHOUT_VARIANT_PRICE = `
            query GetOrderWithoutVariantPrice($id: ID!) {
              order(id: $id) {
                id
                lines {
                  id
                  linePrice
                  productVariant {
                    id
                    name
                  }
                }
              }
            }`;
            const { order } = await adminClient.query(gql(GET_ORDER_WITHOUT_VARIANT_PRICE), {
                id: addItemToOrder.id,
            });

            expect(order).toEqual({
                id: 'T_1',
                lines: [
                    {
                        id: 'T_1',
                        linePrice: 129900,
                        productVariant: {
                            id: 'T_1',
                            name: 'Laptop 13 inch 8GB',
                        },
                    },
                ],
            });

            try {
                // The API will only throw if one of the price fields is requested in the query
                const GET_ORDER_WITH_VARIANT_PRICE = `
                query GetOrderWithVariantPrice($id: ID!) {
                  order(id: $id) {
                    id
                    lines {
                      id
                      linePrice
                      productVariant {
                        id
                        name
                        price
                      }
                    }
                  }
                }`;
                await adminClient.query(gql(GET_ORDER_WITH_VARIANT_PRICE), {
                    id: addItemToOrder.id,
                });
                fail(`Should have thrown`);
            } catch (e: unknown) {
                expect((e as Error).message).toContain(
                    'No price information was found for ProductVariant ID "1" in the Channel "second-channel"',
                );
            }
        });
    });

    describe('assigning ProductVariant to Channels', () => {
        let product1: NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_2',
            });
            productGuard.assertSuccess(product);
            product1 = product;
        });

        it(
            'throws if attempting to assign ProductVariant to channel to which the admin has no access',
            assertThrowsWithMessage(async () => {
                await adminClient.asUserWithCredentials('admin2@test.com', 'test');
                await adminClient.query(assignProductVariantToChannelDocument, {
                    input: {
                        channelId: 'T_3',
                        productVariantIds: [product1.variants[0].id],
                    },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it('assigns ProductVariant to Channel and applies price factor', async () => {
            const PRICE_FACTOR = 0.5;
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { assignProductVariantsToChannel } = await adminClient.query(
                assignProductVariantToChannelDocument,
                {
                    input: {
                        channelId: 'T_3',
                        productVariantIds: [product1.variants[0].id],
                        priceFactor: PRICE_FACTOR,
                    },
                },
            );

            expect(assignProductVariantsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });
            productGuard.assertSuccess(product);
            expect(product.channels.map(c => c.id).sort()).toEqual(['T_3']);
            // Third Channel is configured to include taxes in price, so they should be the same.
            expect(product.variants.map(v => v.priceWithTax)).toEqual([
                Math.round(product1.variants[0].priceWithTax * PRICE_FACTOR),
            ]);

            // Third Channel has the default currency EUR
            expect(product.variants.map(v => v.currencyCode)).toEqual(['EUR']);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product: check } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });
            productGuard.assertSuccess(check);

            // from the default channel, all channels are visible
            expect(check.channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);
            expect(check.variants[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);
            expect(check.variants[1].channels.map(c => c.id).sort()).toEqual(['T_1']);
        });

        it('assigns the ProductVariant options and option groups to the Channel', async () => {
            const [expectedOption] = product1.variants[0].options;
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);
            const { productVariant } = await adminClient.query(getProductVariantOptionGroupsDocument, {
                id: product1.variants[0].id,
            });
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            expect(productVariant?.options.map(o => [o.id, o.group.id])).toEqual([
                [expectedOption.id, expectedOption.groupId],
            ]);
        });

        it('does not assign ProductVariant to same channel twice', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { assignProductVariantsToChannel } = await adminClient.query(
                assignProductVariantToChannelDocument,
                {
                    input: {
                        channelId: 'T_3',
                        productVariantIds: [product1.variants[0].id],
                    },
                },
            );
            expect(assignProductVariantsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);
        });

        it(
            'throws if attempting to remove ProductVariant from default Channel',
            assertThrowsWithMessage(async () => {
                await adminClient.query(removeProductVariantFromChannelDocument, {
                    input: {
                        productVariantIds: [product1.variants[0].id],
                        channelId: 'T_1',
                    },
                });
            }, 'Items cannot be removed from the default Channel'),
        );

        it('removes ProductVariant but not Product from Channel', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { assignProductVariantsToChannel } = await adminClient.query(
                assignProductVariantToChannelDocument,
                {
                    input: {
                        channelId: 'T_3',
                        productVariantIds: [product1.variants[1].id],
                    },
                },
            );
            expect(assignProductVariantsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);

            const { removeProductVariantsFromChannel } = await adminClient.query(
                removeProductVariantFromChannelDocument,
                {
                    input: {
                        productVariantIds: [product1.variants[1].id],
                        channelId: 'T_3',
                    },
                },
            );
            expect(removeProductVariantsFromChannel[0].channels.map(c => c.id)).toEqual(['T_1']);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });
            productGuard.assertSuccess(product);
            expect(product.channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);
        });

        it('removes ProductVariant and Product from Channel', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { removeProductVariantsFromChannel } = await adminClient.query(
                removeProductVariantFromChannelDocument,
                {
                    input: {
                        productVariantIds: [product1.variants[0].id],
                        channelId: 'T_3',
                    },
                },
            );

            expect(removeProductVariantsFromChannel[0].channels.map(c => c.id)).toEqual(['T_1']);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });
            productGuard.assertSuccess(product);
            expect(product.channels.map(c => c.id).sort()).toEqual(['T_1']);
        });
    });

    describe('creating Product in sub-channel', () => {
        let createdProduct: ResultOf<typeof createProductDocument>['createProduct'];
        let createdVariant: FragmentOf<typeof productVariantFragment>;

        it('creates a Product in sub-channel', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);

            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channel Product',
                            slug: 'channel-product',
                            description: 'Channel product',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'PV1',
                        optionIds: [],
                        translations: [{ languageCode: LanguageCode.en, name: 'Variant 1' }],
                    },
                ],
            });

            createdProduct = createProduct;
            const firstVariant = createProductVariants[0];
            productVariantGuard.assertSuccess(firstVariant);
            createdVariant = firstVariant;

            // from sub-channel, only that channel is visible
            expect(createdProduct.channels.map(c => c.id).sort()).toEqual(['T_2']);
            expect(createdVariant.channels.map(c => c.id).sort()).toEqual(['T_2']);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: createProduct.id,
            });
            productGuard.assertSuccess(product);

            // from the default channel, all channels are visible
            expect(product.channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2']);
            expect(product.variants[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2']);
        });
    });

    // https://github.com/vendure-ecommerce/vendure/issues/4532
    describe('creating a new variant for a product already assigned to another channel', () => {
        let testProduct: ResultOf<typeof createProductDocument>['createProduct'];
        let colorGroupId: string;
        let redOptionId: string;
        let assetId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            // Create an asset in the default channel to attach to the new variant
            const { createAssets } = await adminClient.fileUploadMutation({
                mutation: createAssetsDocument,
                filePaths: [path.join(__dirname, 'fixtures/assets/pps2.jpg')],
                mapVariables: filePaths => ({
                    input: filePaths.map(() => ({ file: null })),
                }),
            });
            assetId = createAssets[0].id;

            // Create a product in the default channel
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channel Variant Test Product',
                            slug: 'channel-variant-test-product',
                            description: 'Testing variant channel inheritance',
                        },
                    ],
                },
            });
            testProduct = createProduct;

            // Create an option group with one option
            const { createProductOptionGroup } = await adminClient.query(
                createProductOptionGroupDocument,
                {
                    input: {
                        code: 'test-color',
                        translations: [{ languageCode: LanguageCode.en, name: 'Color' }],
                        options: [
                            {
                                code: 'red',
                                translations: [{ languageCode: LanguageCode.en, name: 'Red' }],
                            },
                        ],
                    },
                },
            );
            colorGroupId = createProductOptionGroup.id;
            redOptionId = createProductOptionGroup.options[0].id;

            // Attach option group to product
            await adminClient.query(addOptionGroupToProductDocument, {
                productId: testProduct.id,
                optionGroupId: colorGroupId,
            });

            // Create first variant with the red option
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: testProduct.id,
                        sku: 'CHAN-VAR-RED',
                        price: 1000,
                        optionIds: [redOptionId],
                        translations: [{ languageCode: LanguageCode.en, name: 'Red Variant' }],
                    },
                ],
            });
            productVariantGuard.assertSuccess(createProductVariants[0]);

            // Assign the product to the third channel (pricesIncludeTax: true, EUR)
            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: 'T_3',
                    productIds: [testProduct.id],
                    priceFactor: 1,
                },
            });

            // Assign the default stock location to the third channel so that
            // ensureStockLevelsForChannel has a location to seed StockLevels at when the
            // new variant is created (new channels do not get a stock location by default).
            const { stockLocations } = await adminClient.query(getStockLocationsDocument);
            await adminClient.query(assignStockLocationToChannelDocument, {
                input: {
                    channelId: 'T_3',
                    stockLocationIds: [stockLocations.items[0].id],
                },
            });
        });

        it('new variant is automatically assigned to the same channels as the product', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            // Create a new option after the product was assigned to the channel
            const { createProductOption } = await adminClient.query(createProductOptionDocument, {
                input: {
                    productOptionGroupId: colorGroupId,
                    code: 'blue',
                    translations: [{ languageCode: LanguageCode.en, name: 'Blue' }],
                },
            });

            // Create a new variant with the new option
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: testProduct.id,
                        sku: 'CHAN-VAR-BLUE',
                        price: 2000,
                        optionIds: [createProductOption.id],
                        assetIds: [assetId],
                        featuredAssetId: assetId,
                        translations: [{ languageCode: LanguageCode.en, name: 'Blue Variant' }],
                    },
                ],
            });
            const newVariant = createProductVariants[0];
            productVariantGuard.assertSuccess(newVariant);

            // From the default channel, the new variant should be in both channels
            expect(newVariant.channels.map(c => c.id).sort()).toEqual(['T_1', 'T_3']);
        });

        it('new variant is visible in the assigned channel', async () => {
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            // Both variants should be visible in the third channel
            expect(product.variants).toHaveLength(2);
            expect(product.variants.map(v => v.sku).sort()).toEqual([
                'CHAN-VAR-BLUE',
                'CHAN-VAR-RED',
            ]);
        });

        it('new variant has correct price in the tax-inclusive assigned channel', async () => {
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();
            // Third channel has pricesIncludeTax: true and uses EUR.
            // assignProductVariantsToChannel writes the variant's net price (2000) as the
            // channel price; with 20% tax applied the gross priceWithTax is 2000 * 1.2 = 2400.
            expect(blueVariant!.priceWithTax).toBe(2400);
            expect(blueVariant!.currencyCode).toBe(CurrencyCode.EUR);
        });

        it('new variant has stock initialized in the assigned channel', async () => {
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);
            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();

            // Assert on the channel-filtered `stockLevels` array (queried from the third
            // channel) rather than `stockOnHand` — this proves ensureStockLevelsForChannel
            // actually seeded a StockLevel row for the third channel's stock location,
            // which a `stockOnHand === 0` check alone could not distinguish from "no row".
            const { productVariants } = await adminClient.query(getVariantStockLevelsDocument, {
                options: { filter: { id: { eq: blueVariant!.id } } },
            });
            const stockLevels = productVariants.items[0]?.stockLevels ?? [];
            expect(stockLevels.length).toBeGreaterThan(0);
            expect(stockLevels[0].stockOnHand).toBe(0);
        });

        it('new variant assets are assigned to the assigned channel', async () => {
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();
            // The asset attached at creation time should be assigned to the third channel
            // (via assetService.assignToChannel inside assignProductVariantsToChannel)
            // and therefore visible/resolvable when querying from that channel.
            expect(blueVariant!.assets).toHaveLength(1);
            expect(blueVariant!.assets[0].id).toBe(assetId);
            expect(blueVariant!.featuredAsset).toBeDefined();
            expect(blueVariant!.featuredAsset!.id).toBe(assetId);
        });

        it('new variant options and option groups are accessible in the assigned channel', async () => {
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            // The option group should be visible in the third channel
            expect(product.optionGroups).toHaveLength(1);
            expect(product.optionGroups[0].code).toBe('test-color');

            // The new variant's options should have valid group references
            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();
            expect(blueVariant!.options).toHaveLength(1);
            expect(blueVariant!.options[0].code).toBe('blue');
            expect(blueVariant!.options[0].groupId).toBe(product.optionGroups[0].id);
        });

        it(
            'respects permissions: throws if user lacks UpdateCatalog on a target channel',
            assertThrowsWithMessage(async () => {
                await adminClient.asSuperAdmin();
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

                // Create a new option so we have a valid optionId for the variant
                const { createProductOption } = await adminClient.query(createProductOptionDocument, {
                    input: {
                        productOptionGroupId: colorGroupId,
                        code: 'green',
                        translations: [{ languageCode: LanguageCode.en, name: 'Green' }],
                    },
                });

                // Create a role with UpdateCatalog only on the default channel
                const { createRole } = await adminClient.query(createRoleDocument, {
                    input: {
                        description: 'default-channel-catalog-admin',
                        code: 'default-channel-catalog-admin',
                        channelIds: ['T_1'],
                        permissions: [Permission.UpdateCatalog, Permission.ReadCatalog],
                    },
                });
                await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: 'Limited',
                        lastName: 'Admin',
                        emailAddress: 'limited-admin@test.com',
                        password: 'test',
                        roleIds: [createRole.id],
                    },
                });

                // This user can create variants on the default channel,
                // but lacks UpdateCatalog on T_3 where the product is also assigned.
                // assignProductVariantsToChannel should throw ForbiddenError.
                await adminClient.asUserWithCredentials('limited-admin@test.com', 'test');
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.query(createProductVariantsDocument, {
                    input: [
                        {
                            productId: testProduct.id,
                            sku: 'CHAN-VAR-GREEN',
                            price: 3000,
                            optionIds: [createProductOption.id],
                            translations: [{ languageCode: LanguageCode.en, name: 'Green Variant' }],
                        },
                    ],
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it('does not leave an orphaned variant after a permission-denied create', async () => {
            // The create above runs inside a @Transaction(), so the ForbiddenError thrown
            // by assignProductVariantsToChannel must roll back the whole operation — no
            // partially-created CHAN-VAR-GREEN variant should remain.
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);
            expect(product.variants.some(v => v.sku === 'CHAN-VAR-GREEN')).toBe(false);
        });

        afterAll(async () => {
            // Reset to super admin for subsequent test suites
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    describe('updating Product in sub-channel', () => {
        it(
            'throws if attempting to update a Product which is not assigned to that Channel',
            assertThrowsWithMessage(async () => {
                adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_2',
                        translations: [{ languageCode: LanguageCode.en, name: 'xyz' }],
                    },
                });
            }, 'No Product with the id "2" could be found'),
        );
    });

    describe('updating channel defaultCurrencyCode', () => {
        let secondChannelId: string;
        const channelGuard: ErrorResultGuard<FragmentOf<typeof channelFragment>> = createErrorResultGuard(
            input => !!input.id,
        );

        beforeAll(async () => {
            const { channels } = await adminClient.query(getChannelsDocument);
            const secondChannel = channels.items.find(c => c.token === SECOND_CHANNEL_TOKEN);
            if (!secondChannel) {
                throw new Error('Second channel not found');
            }
            secondChannelId = secondChannel.id;
        });

        it('updates variant prices from old default to new', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {});

            expect(productVariants.items.map(i => i.currencyCode)).toEqual(['GBP']);

            const { updateChannel } = await adminClient.query(updateChannelDocument, {
                input: {
                    id: secondChannelId,
                    availableCurrencyCodes: [CurrencyCode.MYR, CurrencyCode.GBP, CurrencyCode.EUR],
                    defaultCurrencyCode: CurrencyCode.MYR,
                },
            });

            channelGuard.assertSuccess(updateChannel);
            expect(updateChannel.defaultCurrencyCode).toBe(CurrencyCode.MYR);

            const { productVariants: variantsAfter } = await adminClient.query(
                getProductVariantListDocument,
                {},
            );

            expect(variantsAfter.items.map(i => i.currencyCode)).toEqual(['MYR']);
        });

        it('does not change prices in other currencies', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {});

            const { updateProductVariants } = await adminClient.query(updateProductVariantsDocument, {
                input: productVariants.items.map(i => ({
                    id: i.id,
                    prices: [
                        { price: 100, currencyCode: CurrencyCode.GBP },
                        { price: 200, currencyCode: CurrencyCode.MYR },
                        { price: 300, currencyCode: CurrencyCode.EUR },
                    ],
                })),
            });

            expect(updateProductVariants[0]?.prices.sort((a, b) => a.price - b.price)).toEqual([
                { currencyCode: 'GBP', price: 100 },
                { currencyCode: 'MYR', price: 200 },
                { currencyCode: 'EUR', price: 300 },
            ]);
            expect(updateProductVariants[0]?.currencyCode).toBe('MYR');

            await adminClient.query(updateChannelDocument, {
                input: {
                    id: secondChannelId,
                    availableCurrencyCodes: [
                        CurrencyCode.MYR,
                        CurrencyCode.GBP,
                        CurrencyCode.EUR,
                        CurrencyCode.AUD,
                    ],
                    defaultCurrencyCode: CurrencyCode.AUD,
                },
            });

            const { productVariants: after } = await adminClient.query(getProductVariantListDocument, {});

            expect(after.items.map(i => i.currencyCode)).toEqual(['AUD']);
            expect(after.items[0]?.prices.sort((a, b) => a.price - b.price)).toEqual([
                { currencyCode: 'GBP', price: 100 },
                { currencyCode: 'AUD', price: 200 },
                { currencyCode: 'EUR', price: 300 },
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/2391
        it('does not duplicate an existing price', async () => {
            await adminClient.query(updateChannelDocument, {
                input: {
                    id: secondChannelId,
                    defaultCurrencyCode: CurrencyCode.GBP,
                },
            });

            const { productVariants: after } = await adminClient.query(getProductVariantListDocument, {});

            expect(after.items.map(i => i.currencyCode)).toEqual(['GBP']);
            expect(after.items[0]?.prices.sort((a, b) => a.price - b.price)).toEqual([
                { currencyCode: 'GBP', price: 100 },
                { currencyCode: 'AUD', price: 200 },
                { currencyCode: 'EUR', price: 300 },
            ]);
        });
    });

    describe('querying products', () => {
        // https://github.com/vendurehq/vendure/issues/2924
        it('find by slug with multiple channels', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);

            const { createProduct: secondChannelProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channel 2 Product',
                            slug: 'unique-slug',
                            description: 'Channel 2 product',
                        },
                    ],
                },
            });

            expect(secondChannelProduct.slug).toBe('unique-slug');

            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const { createProduct: thirdChannelProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channel 3 Product',
                            slug: 'unique-slug',
                            description: 'Channel 3 product',
                        },
                    ],
                },
            });

            expect(thirdChannelProduct.slug).toBe('unique-slug');

            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { product: result1 } = await adminClient.query(getProductWithVariantsDocument, {
                slug: 'unique-slug',
            });
            expect(result1?.name).toBe('Channel 2 Product');

            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);
            const { product: result2 } = await adminClient.query(getProductWithVariantsDocument, {
                slug: 'unique-slug',
            });
            expect(result2?.name).toBe('Channel 3 Product');
        });
    });

    // OSS-666 — ProductVariantService.softDelete must be channel-scoped. Without it, an admin
    // scoped to one channel can soft-delete a ProductVariant that belongs only to another channel
    // (a cross-channel data-integrity bypass — the delete-path analogue of the #5043 guards).
    describe('cross-channel ProductVariant deletion protection', () => {
        let defaultOnlyVariantId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            // A product — and therefore its variant — that lives only in the default channel (T_1).
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'OSS-666 Default-only Product',
                            slug: 'oss-666-default-only',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'OSS-666-VARIANT',
                        optionIds: [],
                        translations: [{ languageCode: LanguageCode.en, name: 'OSS-666 Variant' }],
                    },
                ],
            });
            const variant = createProductVariants[0];
            productVariantGuard.assertSuccess(variant);
            defaultOnlyVariantId = variant.id;

            // An administrator scoped to the second channel (T_2) with delete permissions.
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    description: 'second channel deleter',
                    code: 'second-channel-deleter',
                    channelIds: ['T_2'],
                    permissions: [
                        Permission.ReadCatalog,
                        Permission.DeleteCatalog,
                        Permission.DeleteProduct,
                    ],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Deleter',
                    lastName: 'Two',
                    emailAddress: 'deleter2@test.com',
                    password: 'test',
                    roleIds: [createRole.id],
                },
            });
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it(
            'a second-channel admin cannot delete a variant that lives only in the default channel',
            assertThrowsWithMessage(async () => {
                await adminClient.asUserWithCredentials('deleter2@test.com', 'test');
                adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
                await adminClient.query(deleteProductVariantDocument, { id: defaultOnlyVariantId });
                // Deferred so `defaultOnlyVariantId` (set in beforeAll) is read at throw time, not
                // at test-registration time when it is still undefined.
            }, () => `No ProductVariant with the id "${defaultOnlyVariantId.replace(/^T_/, '')}" could be found`),
        );

        it('the variant still exists after the cross-channel delete attempt', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                options: { filter: { id: { eq: defaultOnlyVariantId } } },
            });
            expect(productVariants.items.map(v => v.id)).toEqual([defaultOnlyVariantId]);
        });

        it('the variant can still be deleted from its own (default) channel', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { deleteProductVariant } = await adminClient.query(deleteProductVariantDocument, {
                id: defaultOnlyVariantId,
            });
            expect(deleteProductVariant.result).toBe(DeletionResult.DELETED);
        });

        // The channel guard must not leak into the product-deletion cascade: deleting a Product is
        // a global operation and must still soft-delete every one of its variants, including any
        // that were individually removed from the deleting admin's channel.
        it('a channel-scoped product delete still cascades to a variant removed from that channel', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'OSS-666 Cascade Product',
                            slug: 'oss-666-cascade',
                            description: '',
                        },
                    ],
                },
            });
            // Two variants (via an option group), so removing one from a channel leaves the other —
            // and therefore the product — assigned to that channel.
            const { createProductOptionGroup } = await adminClient.query(createProductOptionGroupDocument, {
                input: {
                    code: 'oss-666-size',
                    translations: [{ languageCode: LanguageCode.en, name: 'Size' }],
                    options: [
                        { code: 'oss-666-s', translations: [{ languageCode: LanguageCode.en, name: 'S' }] },
                        { code: 'oss-666-l', translations: [{ languageCode: LanguageCode.en, name: 'L' }] },
                    ],
                },
            });
            await adminClient.query(addOptionGroupToProductDocument, {
                productId: createProduct.id,
                optionGroupId: createProductOptionGroup.id,
            });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'OSS-666-CASCADE-S',
                        price: 1000,
                        optionIds: [createProductOptionGroup.options[0].id],
                        translations: [{ languageCode: LanguageCode.en, name: 'Cascade S' }],
                    },
                    {
                        productId: createProduct.id,
                        sku: 'OSS-666-CASCADE-L',
                        price: 1000,
                        optionIds: [createProductOptionGroup.options[1].id],
                        translations: [{ languageCode: LanguageCode.en, name: 'Cascade L' }],
                    },
                ],
            });
            productVariantGuard.assertSuccess(createProductVariants[0]);
            productVariantGuard.assertSuccess(createProductVariants[1]);
            const stayingVariantId = createProductVariants[0].id;
            const removedVariantId = createProductVariants[1].id;

            // Assign the product (and both variants) to the second channel, then remove only the
            // second variant from it. The product stays in T_2 (via the first variant) while the
            // second variant lives only in the default channel.
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: 'T_2', productIds: [createProduct.id] },
            });
            await adminClient.query(removeProductVariantFromChannelDocument, {
                input: { channelId: 'T_2', productVariantIds: [removedVariantId] },
            });

            // A second-channel admin deletes the product from T_2. The cascade must still soft-delete
            // the out-of-channel variant rather than throwing.
            await adminClient.asUserWithCredentials('deleter2@test.com', 'test');
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { deleteProduct } = await adminClient.query(deleteProductDocument, {
                id: createProduct.id,
            });
            expect(deleteProduct.result).toBe(DeletionResult.DELETED);

            // Both variants — including the one removed from T_2 — were soft-deleted by the cascade.
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                options: { filter: { id: { in: [stayingVariantId, removedVariantId] } } },
            });
            expect(productVariants.items).toEqual([]);
        });

        it(
            'deleting an unknown variant id throws rather than reporting DELETED',
            assertThrowsWithMessage(async () => {
                await adminClient.asSuperAdmin();
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.query(deleteProductVariantDocument, { id: 'T_999999' });
            }, 'No ProductVariant with the id "999999" could be found'),
        );

        // deleteProductVariants is @Transaction()-wrapped, so a batch containing an id outside the
        // active channel is rejected in full rather than partially applied. Skipped on sqljs, whose
        // transaction rollback is a no-op (see database-transactions.e2e-spec.ts), so a partial
        // delete would persist and mask the guarantee this test asserts.
        it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
            'deleteProductVariants discards the whole batch when one id is not in the active channel',
            async () => {
                await adminClient.asSuperAdmin();
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

                // A variant which lives only in the default channel, plus one assigned to T_2 as well.
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'OSS-666 Bulk Product',
                                slug: 'oss-666-bulk',
                                description: '',
                            },
                        ],
                    },
                });
                const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: 'OSS-666-BULK',
                            optionIds: [],
                            translations: [{ languageCode: LanguageCode.en, name: 'OSS-666 Bulk Variant' }],
                        },
                    ],
                });
                productVariantGuard.assertSuccess(createProductVariants[0]);
                const defaultOnlyId = createProductVariants[0].id;

                const { createProduct: sharedProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'OSS-666 Bulk Shared Product',
                                slug: 'oss-666-bulk-shared',
                                description: '',
                            },
                        ],
                    },
                });
                const { createProductVariants: sharedVariants } = await adminClient.query(
                    createProductVariantsDocument,
                    {
                        input: [
                            {
                                productId: sharedProduct.id,
                                sku: 'OSS-666-BULK-SHARED',
                                optionIds: [],
                                translations: [
                                    { languageCode: LanguageCode.en, name: 'OSS-666 Bulk Shared Variant' },
                                ],
                            },
                        ],
                    },
                );
                productVariantGuard.assertSuccess(sharedVariants[0]);
                const sharedId = sharedVariants[0].id;
                await adminClient.query(assignProductToChannelDocument, {
                    input: { channelId: 'T_2', productIds: [sharedProduct.id] },
                });

                // A T_2 admin deletes both in one call. Only one of them is in T_2.
                await adminClient.asUserWithCredentials('deleter2@test.com', 'test');
                adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
                await expect(
                    adminClient.query(deleteProductVariantsDocument, { ids: [sharedId, defaultOnlyId] }),
                ).rejects.toThrow('No ProductVariant with the id');

                // The batch was rejected in full: the variant the admin *could* have deleted survives.
                await adminClient.asSuperAdmin();
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                    options: { filter: { id: { in: [sharedId, defaultOnlyId] } } },
                });
                expect(productVariants.items.map(v => v.id).sort()).toEqual(
                    [sharedId, defaultOnlyId].sort(),
                );
            },
        );
    });

    // #5493 — assigning to a Channel must not fail on a soft-deleted ProductOption
    describe('assigning to Channels when an option group has a soft-deleted option', () => {
        let productId: string;
        let optionGroupId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Soft Deleted Option Product',
                            slug: 'soft-deleted-option-product',
                            description: '',
                        },
                    ],
                },
            });
            productId = createProduct.id;

            const { createProductOptionGroup } = await adminClient.query(createProductOptionGroupDocument, {
                input: {
                    code: 'soft-deleted-option-size',
                    translations: [{ languageCode: LanguageCode.en, name: 'Size' }],
                    options: [
                        { code: 'sdo-small', translations: [{ languageCode: LanguageCode.en, name: 'S' }] },
                        { code: 'sdo-large', translations: [{ languageCode: LanguageCode.en, name: 'L' }] },
                    ],
                },
            });
            optionGroupId = createProductOptionGroup.id;
            const [smallOptionId, keptOptionId] = ['sdo-small', 'sdo-large'].map(
                code => createProductOptionGroup.options.find(o => o.code === code)?.id ?? fail(code),
            );

            await adminClient.query(addOptionGroupToProductDocument, { productId, optionGroupId });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId,
                        sku: 'SDO-S',
                        price: 1000,
                        optionIds: [smallOptionId],
                        translations: [{ languageCode: LanguageCode.en, name: 'Small' }],
                    },
                    {
                        productId,
                        sku: 'SDO-L',
                        price: 1000,
                        optionIds: [keptOptionId],
                        translations: [{ languageCode: LanguageCode.en, name: 'Large' }],
                    },
                ],
            });
            const smallVariant = createProductVariants.find(v => v?.sku === 'SDO-S');
            productVariantGuard.assertSuccess(smallVariant);

            // The option is still referenced by the soft-deleted variant, so it is soft-deleted too.
            await adminClient.query(deleteProductVariantDocument, { id: smallVariant.id });
            const { deleteProductOption } = await adminClient.query(deleteProductOptionDocument, {
                id: smallOptionId,
            });
            expect(deleteProductOption.result).toBe(DeletionResult.DELETED);
        });

        it('assignProductsToChannel succeeds', async () => {
            const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: 'T_3', productIds: [productId] },
            });
            expect(assignProductsToChannel[0].channels.map(c => c.id)).toContain('T_3');

            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, { id: productId });
            productGuard.assertSuccess(product);
            expect(product.optionGroups.map(g => g.id)).toEqual([optionGroupId]);
            expect(product.variants.map(v => v.sku)).toEqual(['SDO-L']);
            expect(product.variants[0].options.map(o => o.code)).toEqual(['sdo-large']);
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('assignProductOptionGroupsToChannel succeeds', async () => {
            const { assignProductOptionGroupsToChannel } = await adminClient.query(
                assignProductOptionGroupsToChannelDocument,
                { input: { channelId: 'T_2', productOptionGroupIds: [optionGroupId] } },
            );
            expect(assignProductOptionGroupsToChannel.map(g => g.id)).toEqual([optionGroupId]);
        });
    });

    // #5556 — assignProductVariantsToChannel assigns the variant's options and option groups
    describe('assigning ProductVariant to Channel with options', () => {
        let productId: string;
        let variantId: string;
        let blueVariantId: string;
        let optionId: string;
        let blueOptionId: string;
        let optionGroupId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Variant Option Channel Product',
                            slug: 'variant-option-channel-product',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductOptionGroup } = await adminClient.query(createProductOptionGroupDocument, {
                input: {
                    code: 'variant-option-channel-colour',
                    translations: [{ languageCode: LanguageCode.en, name: 'Colour' }],
                    options: [
                        { code: 'voc-red', translations: [{ languageCode: LanguageCode.en, name: 'Red' }] },
                        { code: 'voc-blue', translations: [{ languageCode: LanguageCode.en, name: 'Blue' }] },
                    ],
                },
            });
            optionGroupId = createProductOptionGroup.id;
            [optionId, blueOptionId] = ['voc-red', 'voc-blue'].map(
                code => createProductOptionGroup.options.find(o => o.code === code)?.id ?? fail(code),
            );
            productId = createProduct.id;
            await adminClient.query(addOptionGroupToProductDocument, { productId, optionGroupId });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId,
                        sku: 'VOC-RED',
                        price: 1000,
                        optionIds: [optionId],
                        translations: [{ languageCode: LanguageCode.en, name: 'Red' }],
                    },
                    {
                        productId,
                        sku: 'VOC-BLUE',
                        price: 1000,
                        optionIds: [blueOptionId],
                        translations: [{ languageCode: LanguageCode.en, name: 'Blue' }],
                    },
                ],
            });
            [variantId, blueVariantId] = ['VOC-RED', 'VOC-BLUE'].map(
                sku => createProductVariants.find(v => v?.sku === sku)?.id ?? fail(sku),
            );

            // Both variants share the option group, which is assigned once.
            await adminClient.query(assignProductVariantToChannelDocument, {
                input: { channelId: 'T_2', productVariantIds: [variantId, blueVariantId] },
            });
        });

        afterAll(() => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('resolves the option group in the variant list of the target Channel', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { productVariants } = await adminClient.query(getVariantListOptionGroupsDocument, {
                options: { filter: { sku: { in: ['VOC-RED', 'VOC-BLUE'] } }, sort: { sku: SortOrder.DESC } },
            });
            expect(productVariants.items).toEqual([
                { id: variantId, options: [{ id: optionId, group: { id: optionGroupId } }] },
                { id: blueVariantId, options: [{ id: blueOptionId, group: { id: optionGroupId } }] },
            ]);
        });

        it('skips a soft-deleted option and group referenced by an active variant', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            // Soft-delete the blue option: it stays referenced by the soft-deleted blue variant.
            await adminClient.query(deleteProductVariantDocument, { id: blueVariantId });
            const { deleteProductOption } = await adminClient.query(deleteProductOptionDocument, {
                id: blueOptionId,
            });
            expect(deleteProductOption.result).toBe(DeletionResult.DELETED);

            // updateProductVariants rejects a soft-deleted option, so the repository points the active
            // variant at it directly. Deleting the group then soft-deletes it, as the option is in use.
            const { rawConnection } = server.app.get(TransactionalConnection);
            const variantRepository = rawConnection.getRepository(ProductVariant);
            const variant = await variantRepository.findOneOrFail({
                where: { sku: 'VOC-RED' },
                relations: { options: true },
            });
            variant.options = [
                await rawConnection
                    .getRepository(ProductOption)
                    .findOneOrFail({ where: { code: 'voc-blue' } }),
            ];
            await variantRepository.save(variant);
            const { deleteProductOptionGroup } = await adminClient.query(deleteProductOptionGroupDocument, {
                id: optionGroupId,
                force: true,
            });
            expect(deleteProductOptionGroup.result).toBe(DeletionResult.DELETED);

            const { assignProductVariantsToChannel } = await adminClient.query(
                assignProductVariantToChannelDocument,
                { input: { channelId: 'T_3', productVariantIds: [variantId] } },
            );
            expect(assignProductVariantsToChannel[0].channels.map(c => c.id).sort()).toEqual([
                'T_1',
                'T_2',
                'T_3',
            ]);
            const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: 'T_3', productIds: [productId] },
            });
            expect(assignProductsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2', 'T_3']);
        });
    });

    // https://github.com/vendurehq/vendure/issues/6221
    describe('loading ProductVariant eager relations without multiplying rows', () => {
        let productId: string;
        let variantId: string;
        let orderLineId: string;
        let collectionId: string;

        const captureSql = async <T>(fn: () => Promise<T>): Promise<{ result: T; statements: string[] }> => {
            const dataSource = server.app.get(TransactionalConnection).rawConnection;
            const previousLogger = dataSource.logger;
            const statements: string[] = [];
            const capturingLogger = Object.create(previousLogger);
            capturingLogger.logQuery = (query: string) => statements.push(query);
            dataSource.logger = capturingLogger;
            try {
                const result = await fn();
                return { result, statements };
            } finally {
                dataSource.logger = previousLogger;
            }
        };

        const assertNoPriceTranslationCrossJoin = (statements: string[]) => {
            expect(statements.some(sql => sql.includes('product_variant_translation'))).toBe(true);
            expect(statements.some(sql => sql.includes('product_variant_price'))).toBe(true);
            expect(
                statements.filter(
                    sql =>
                        sql.includes('product_variant_price') && sql.includes('product_variant_translation'),
                ),
            ).toEqual([]);
        };

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'No Multiply Product EN',
                            slug: 'no-multiply-product-en',
                            description: '',
                        },
                        {
                            languageCode: LanguageCode.de,
                            name: 'No Multiply Product DE',
                            slug: 'no-multiply-product-de',
                            description: '',
                        },
                    ],
                },
            });
            productId = createProduct.id;

            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId,
                        sku: 'NO-MULTIPLY-SKU',
                        price: 5000,
                        trackInventory: GlobalFlag.FALSE,
                        optionIds: [],
                        translations: [
                            { languageCode: LanguageCode.en, name: 'No Multiply Variant EN' },
                            { languageCode: LanguageCode.de, name: 'No Multiply Variant DE' },
                        ],
                    },
                ],
            });
            const createdVariant = createProductVariants[0];
            productVariantGuard.assertSuccess(createdVariant);
            variantId = createdVariant.id;

            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: 'T_2',
                    productIds: [productId],
                },
            });

            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            await adminClient.query(updateProductVariantsDocument, {
                input: [
                    {
                        id: variantId,
                        prices: [{ currencyCode: CurrencyCode.GBP, price: 1111 }],
                    },
                ],
            });

            const { createCollection } = await adminClient.query(createVariantCollectionDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'No Multiply Collection',
                            slug: 'no-multiply-collection',
                            description: '',
                        },
                    ],
                    filters: [
                        {
                            code: 'variant-name-filter',
                            arguments: [
                                { name: 'operator', value: 'contains' },
                                { name: 'term', value: 'No Multiply Variant' },
                            ],
                        },
                    ],
                },
            });
            collectionId = createCollection.id;

            // Populate collection membership synchronously for the test
            const numericCollectionId = Number(collectionId.replace('T_', ''));
            const numericVariantId = Number(variantId.replace('T_', ''));
            await server.app
                .get(TransactionalConnection)
                .rawConnection.createQueryBuilder()
                .relation(ProductVariant, 'collections')
                .of(numericVariantId)
                .add(numericCollectionId);

            shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: variantId,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            orderLineId = addItemToOrder.lines[addItemToOrder.lines.length - 1].id;
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('findOne() and findByIds() do not join prices and translations together', async () => {
            const ctx = await server.app.get(RequestContextService).create({
                apiType: 'admin',
                channelOrToken: SECOND_CHANNEL_TOKEN,
                languageCode: LanguageCode.de,
            });
            const productVariantService = server.app.get(ProductVariantService);
            const numericVariantId = Number(variantId.replace('T_', ''));

            const one = await captureSql(() => productVariantService.findOne(ctx, numericVariantId));
            assertNoPriceTranslationCrossJoin(one.statements);
            expect(one.result?.name).toBe('No Multiply Variant DE');
            expect(one.result?.product.name).toBe('No Multiply Product DE');
            expect(one.result?.priceWithTax).toBe(1111);

            const byIds = await captureSql(() => productVariantService.findByIds(ctx, [numericVariantId]));
            assertNoPriceTranslationCrossJoin(byIds.statements);
            expect(byIds.result).toHaveLength(1);
            expect(byIds.result[0].name).toBe('No Multiply Variant DE');
            expect(byIds.result[0].priceWithTax).toBe(1111);
        });

        it('findAll(), getVariantsByProductId(), and getVariantsByCollectionId() do not join prices and translations together', async () => {
            const ctx = await server.app.get(RequestContextService).create({
                apiType: 'admin',
                channelOrToken: SECOND_CHANNEL_TOKEN,
                languageCode: LanguageCode.de,
            });
            const productVariantService = server.app.get(ProductVariantService);
            const numericProductId = Number(productId.replace('T_', ''));
            const numericCollectionId = Number(collectionId.replace('T_', ''));

            const all = await captureSql(() =>
                productVariantService.findAll(ctx, {
                    filter: { sku: { eq: 'NO-MULTIPLY-SKU' } },
                }),
            );
            assertNoPriceTranslationCrossJoin(all.statements);
            expect(all.result.items).toHaveLength(1);
            expect(all.result.items[0].name).toBe('No Multiply Variant DE');
            expect(all.result.items[0].priceWithTax).toBe(1111);

            const sortedByName = await captureSql(() =>
                productVariantService.findAll(ctx, {
                    filter: { name: { contains: 'No Multiply Variant DE' } },
                    sort: { name: SortOrder.ASC },
                }),
            );
            assertNoPriceTranslationCrossJoin(sortedByName.statements);
            expect(sortedByName.result.items).toHaveLength(1);
            expect(sortedByName.result.items[0].name).toBe('No Multiply Variant DE');

            const sortedByPrice = await captureSql(() =>
                productVariantService.findAll(ctx, {
                    filter: { sku: { eq: 'NO-MULTIPLY-SKU' } },
                    sort: { price: SortOrder.ASC },
                }),
            );
            assertNoPriceTranslationCrossJoin(sortedByPrice.statements);
            expect(sortedByPrice.result.items).toHaveLength(1);
            expect(sortedByPrice.result.items[0].priceWithTax).toBe(1111);

            const byProduct = await captureSql(() =>
                productVariantService.getVariantsByProductId(ctx, numericProductId),
            );
            assertNoPriceTranslationCrossJoin(byProduct.statements);
            expect(byProduct.result.items).toHaveLength(1);
            expect(byProduct.result.items[0].name).toBe('No Multiply Variant DE');
            expect(byProduct.result.items[0].priceWithTax).toBe(1111);

            const byCollection = await captureSql(() =>
                productVariantService.getVariantsByCollectionId(ctx, numericCollectionId, {}),
            );
            assertNoPriceTranslationCrossJoin(byCollection.statements);
            expect(byCollection.result.items).toHaveLength(1);
            expect(byCollection.result.items[0].name).toBe('No Multiply Variant DE');
            expect(byCollection.result.items[0].priceWithTax).toBe(1111);
        });

        it('getVariantByOrderLineId() does not join prices and translations together', async () => {
            const ctx = await server.app.get(RequestContextService).create({
                apiType: 'admin',
                channelOrToken: SECOND_CHANNEL_TOKEN,
                languageCode: LanguageCode.de,
            });
            const productVariantService = server.app.get(ProductVariantService);
            const numericOrderLineId = Number(orderLineId.replace('T_', ''));

            const byOrderLine = await captureSql(() =>
                productVariantService.getVariantByOrderLineId(ctx, numericOrderLineId),
            );
            assertNoPriceTranslationCrossJoin(byOrderLine.statements);
            expect(byOrderLine.result.name).toBe('No Multiply Variant DE');
            expect(byOrderLine.result.priceWithTax).toBe(1111);
        });
    });
});

const createProductOptionDocument = graphql(`
    mutation CreateProductOption($input: CreateProductOptionInput!) {
        createProductOption(input: $input) {
            id
            code
            name
            groupId
        }
    }
`);

const getVariantStockLevelsDocument = graphql(`
    query GetVariantStockLevels($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                stockLevels {
                    stockLocationId
                    stockOnHand
                    stockAllocated
                }
            }
        }
    }
`);

const getStockLocationsDocument = graphql(`
    query GetStockLocations {
        stockLocations {
            items {
                id
                name
            }
        }
    }
`);

const assignStockLocationToChannelDocument = graphql(`
    mutation AssignStockLocationToChannel($input: AssignStockLocationsToChannelInput!) {
        assignStockLocationsToChannel(input: $input) {
            id
            name
        }
    }
`);

const getVariantListOptionGroupsDocument = graphql(`
    query GetVariantListOptionGroups($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                options {
                    id
                    group {
                        id
                    }
                }
            }
        }
    }
`);

const deleteProductOptionDocument = graphql(`
    mutation DeleteProductOption($id: ID!) {
        deleteProductOption(id: $id) {
            result
            message
        }
    }
`);

const getProductVariantOptionGroupsDocument = graphql(`
    query GetProductVariantOptionGroups($id: ID!) {
        productVariant(id: $id) {
            id
            options {
                id
                group {
                    id
                }
            }
        }
    }
`);

const createVariantCollectionDocument = graphql(`
    mutation CreateVariantCollection($input: CreateCollectionInput!) {
        createCollection(input: $input) {
            id
            name
        }
    }
`);
