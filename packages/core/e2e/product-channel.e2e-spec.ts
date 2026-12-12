import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    DeletionResult,
    LanguageCode,
    OwnerKind,
    Permission,
    SortOrder,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { ProductOption, ProductVariant, TransactionalConnection } from '@vendure/core';
import type { ErrorResultGuard } from '@vendure/testing';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import { fail } from 'assert';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { productVariantFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    addOptionGroupToProductDocument,
    createAdministratorDocument,
    createAssetsDocument,
    createProductDocument,
    createProductOptionGroupDocument,
    createProductVariantsDocument,
    createRoleDocument,
    deleteProductDocument,
    deleteProductOptionGroupDocument,
    deleteProductVariantDocument,
    deleteProductVariantsDocument,
    getProductVariantListDocument,
    getProductWithVariantsDocument,
    updateProductDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { storeScope } from './utils/role-scope';

describe('Store-aware Products and ProductVariants', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const SECOND_STORE_TOKEN = 'second_store_token';
    const THIRD_STORE_TOKEN = 'third_store_token';
    // The Store of the default SalesChannel
    const DEFAULT_STORE_ID = 'T_1';

    let secondStoreId: string;
    let thirdStoreId: string;
    const orderResultGuard: ErrorResultGuard<{ lines: Array<{ id: string }> }> = createErrorResultGuard(
        input => !!input.lines,
    );
    const productGuard: ErrorResultGuard<
        NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>
    > = createErrorResultGuard(input => !!input.id);
    const productVariantGuard: ErrorResultGuard<FragmentOf<typeof productVariantFragment>> =
        createErrorResultGuard(input => !!input.id);

    async function setProductsListing(productIds: string[], storeId: string, status: StoreListingStatus) {
        await adminClient.query(setProductsStoreListingDocument, {
            input: { productIds, storeIds: [storeId], status },
        });
    }

    async function setVariantsListing(
        productVariantIds: string[],
        storeId: string,
        status: StoreListingStatus,
    ) {
        await adminClient.query(setVariantsStoreListingDocument, {
            input: { productVariantIds, storeIds: [storeId], status },
        });
    }

    // A Store context reads its own Store only, so the Stores of a Product are read globally
    async function readStoreIds(id: string) {
        const token = adminClient.getSalesChannelToken();
        adminClient.setSalesChannelToken(null);
        try {
            return (await adminClient.query(productStoreIdsDocument, { id })).product;
        } finally {
            adminClient.setSalesChannelToken(token);
        }
    }

    async function getStoreIds(id: string) {
        const product = await readStoreIds(id);
        return {
            product: product?.storeIds.sort(),
            variants: product?.variants.map(v => v.storeIds.sort()),
        };
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        ({ storeId: secondStoreId } = await createStore(adminClient, {
            code: 'second-store',
            token: SECOND_STORE_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));

        ({ storeId: thirdStoreId } = await createStore(adminClient, {
            code: 'third-store',
            token: THIRD_STORE_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('listing a Product in Stores', () => {
        let product1: NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_1',
            });
            productGuard.assertSuccess(product);
            product1 = product;
        });

        // https://github.com/vendurehq/vendure/issues/4614
        it('lists a Product without variants in a Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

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
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { product: before } = await adminClient.query(getProductWithVariantsDocument, {
                id: createProduct.id,
            });
            expect(before).toBeNull();

            // List the variant-less product in the second Store
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await setProductsListing([createProduct.id], secondStoreId, StoreListingStatus.LISTED);
            expect((await getStoreIds(createProduct.id)).product).toContain(secondStoreId);

            // Verify the product is visible from the second Store
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: createProduct.id,
            });
            productGuard.assertSuccess(product);
            expect(product.id).toBe(createProduct.id);
            expect(product.name).toBe('Product Without Variants');
        });

        // https://github.com/vendurehq/vendure/issues/2716
        it('querying an Order with a variant that was since unlisted from the Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await setProductsListing([product1.id], secondStoreId, StoreListingStatus.LISTED);

            // Create an order in the second Store with the variant just listed
            shopClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: product1.variants[0].id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);

            // Now unlist that Product from the second Store
            await setProductsListing([product1.id], secondStoreId, StoreListingStatus.NOT_LISTED);

            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);

            // The variant has no price in the second Store any more: its price fields are null,
            // and the order line keeps its own price
            const { order } = await adminClient.query(
                gql(`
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
                                    priceWithTax
                                }
                            }
                        }
                    }
                `),
                { id: addItemToOrder.id },
            );

            expect(order).toEqual({
                id: 'T_1',
                lines: [
                    {
                        id: 'T_1',
                        linePrice: 129900,
                        productVariant: {
                            id: 'T_1',
                            name: 'Laptop 13 inch 8GB',
                            price: null,
                            priceWithTax: null,
                        },
                    },
                ],
            });
        });
    });

    describe('listing ProductVariants in Stores', () => {
        let product1: NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_2',
            });
            productGuard.assertSuccess(product);
            product1 = product;
        });

        it('lists a ProductVariant in a Store, and with it the Product', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await setVariantsListing([product1.variants[0].id], thirdStoreId, StoreListingStatus.LISTED);

            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: product1.id,
            });
            productGuard.assertSuccess(product);
            expect(product.variants.map(v => v.id)).toEqual([product1.variants[0].id]);
            // Third Store is configured to include taxes in price, and has the currency EUR
            expect(product.variants.map(v => v.currencyCode)).toEqual(['EUR']);

            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const stores = await getStoreIds(product1.id);
            expect(stores.product).toContain(thirdStoreId);
            expect(stores.variants?.[0]).toContain(thirdStoreId);
            expect(stores.variants?.[1]).not.toContain(thirdStoreId);
        });

        it('unlists a ProductVariant but not the Product from a Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await setVariantsListing([product1.variants[1].id], thirdStoreId, StoreListingStatus.LISTED);
            await setVariantsListing([product1.variants[1].id], thirdStoreId, StoreListingStatus.NOT_LISTED);

            const stores = await getStoreIds(product1.id);
            expect(stores.product).toContain(thirdStoreId);
            expect(stores.variants?.[0]).toContain(thirdStoreId);
            expect(stores.variants?.[1]).not.toContain(thirdStoreId);
        });

        it('unlists the last ProductVariant, and the Product leaves the Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await setVariantsListing([product1.variants[0].id], thirdStoreId, StoreListingStatus.NOT_LISTED);

            const stores = await getStoreIds(product1.id);
            expect(stores.product).not.toContain(thirdStoreId);
        });
    });

    describe('creating Product in a sub-Store', () => {
        let createdProduct: ResultOf<typeof createProductDocument>['createProduct'];
        let createdVariant: FragmentOf<typeof productVariantFragment>;

        it('creates a Product in a sub-Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);

            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Store Product',
                            slug: 'store-product',
                            description: 'Store product',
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

            // from the sub-Store, only that Store is listed
            expect(await getStoreIds(createdProduct.id)).toEqual({
                product: [secondStoreId],
                variants: [[secondStoreId]],
            });

            // The default Store does not list the Product of another Store, so it cannot read it,
            // and a global context sees that only the sub-Store lists it
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: createProduct.id,
            });
            expect(product).toBeNull();
            expect(await getStoreIds(createdProduct.id)).toEqual({
                product: [secondStoreId],
                variants: [[secondStoreId]],
            });

            // Once its owner lists it in the default Store, the default Store reads the Product and its variant
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            await setProductsListing([createProduct.id], DEFAULT_STORE_ID, StoreListingStatus.LISTED);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { product: listed } = await adminClient.query(getProductWithVariantsDocument, {
                id: createProduct.id,
            });
            productGuard.assertSuccess(listed);
            expect(listed.variants.map(v => v.id)).toEqual([createdVariant.id]);
            expect(await getStoreIds(createdProduct.id)).toEqual({
                product: [DEFAULT_STORE_ID, secondStoreId],
                variants: [[DEFAULT_STORE_ID, secondStoreId]],
            });
        });
    });

    // https://github.com/vendure-ecommerce/vendure/issues/4532
    describe('creating a new variant for a product already listed in another Store', () => {
        let testProduct: ResultOf<typeof createProductDocument>['createProduct'];
        let colorGroupId: string;
        let redOptionId: string;
        let assetId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            // Create a global asset, which every Store reads, to attach to the new variant
            adminClient.setSalesChannelToken(null);
            const { createAssets } = await adminClient.fileUploadMutation({
                mutation: createAssetsDocument,
                filePaths: [path.join(__dirname, 'fixtures/assets/pps2.jpg')],
                mapVariables: filePaths => ({
                    input: filePaths.map(() => ({ file: null })),
                }),
            });
            assetId = createAssets[0].id;
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            // Create a product in the default Store, owned by it: an administrator with
            // a role in that Store only may add variants to it, while a global product's base
            // data needs a global role assignment
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    owner: { kind: OwnerKind.STORE, storeId: DEFAULT_STORE_ID },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Store Variant Test Product',
                            slug: 'store-variant-test-product',
                            description: 'Testing variant Store inheritance',
                        },
                    ],
                },
            });
            testProduct = createProduct;

            // Create an option group with one option
            const { createProductOptionGroup } = await adminClient.query(createProductOptionGroupDocument, {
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
            });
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

            // List the product in the third Store (pricesIncludeTax: true, EUR)
            await setProductsListing([testProduct.id], thirdStoreId, StoreListingStatus.LISTED);

            // Give the third Store the default stock location so that there is a location to seed
            // StockLevels at when the new variant is created (new Stores get no stock location
            // by default).
            const { stockLocations } = await adminClient.query(getStockLocationsDocument);
            await adminClient.query(assignStockLocationsToStoresDocument, {
                input: {
                    storeIds: [thirdStoreId],
                    stockLocationIds: [stockLocations.items[0].id],
                },
            });
        });

        it('new variant is automatically listed in the same Stores as the product', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            // Create a new option after the product was listed in the Store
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

            // From the default Store, the new variant should be in both Stores
            const product = await readStoreIds(testProduct.id);
            const variantStoreIds = product?.variants.find(v => v.id === newVariant.id)?.storeIds;
            expect(variantStoreIds).toEqual(expect.arrayContaining([DEFAULT_STORE_ID, thirdStoreId]));
        });

        it('new variant is visible in the listed Store', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            // Both variants should be visible in the third Store
            expect(product.variants).toHaveLength(2);
            expect(product.variants.map(v => v.sku).sort()).toEqual(['CHAN-VAR-BLUE', 'CHAN-VAR-RED']);
        });

        it('new variant has the right price in the tax-inclusive listed Store', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();
            // Third Store has pricesIncludeTax: true and uses EUR.
            expect(blueVariant!.priceWithTax).toBe(2400);
            expect(blueVariant!.currencyCode).toBe(CurrencyCode.EUR);
        });

        it('new variant has stock initialized in the listed Store', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);
            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();

            // Assert on the Store-filtered `stockLevels` array (queried from the third
            // Store) rather than `stockOnHand` — this proves a StockLevel row was seeded
            // for the third Store's stock location,
            // which a `stockOnHand === 0` check alone could not distinguish from "no row".
            const { productVariants } = await adminClient.query(getVariantStockLevelsDocument, {
                options: { filter: { id: { eq: blueVariant!.id } } },
            });
            const stockLevels = productVariants.items[0]?.stockLevels ?? [];
            expect(stockLevels.length).toBeGreaterThan(0);
            expect(stockLevels[0].stockOnHand).toBe(0);
        });

        it('new variant assets are visible in the listed Store', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();
            // The asset attached at creation time should be visible when querying from the third Store.
            expect(blueVariant!.assets).toHaveLength(1);
            expect(blueVariant!.assets[0].id).toBe(assetId);
            expect(blueVariant!.featuredAsset).toBeDefined();
            expect(blueVariant!.featuredAsset!.id).toBe(assetId);
        });

        it('new variant options and option groups are accessible in the listed Store', async () => {
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);

            // The option group should be visible in the third Store
            expect(product.optionGroups).toHaveLength(1);
            expect(product.optionGroups[0].code).toBe('test-color');

            // The new variant's options should have valid group references
            const blueVariant = product.variants.find(v => v.sku === 'CHAN-VAR-BLUE');
            expect(blueVariant).toBeDefined();
            expect(blueVariant!.options).toHaveLength(1);
            expect(blueVariant!.options[0].code).toBe('blue');
            expect(blueVariant!.options[0].groupId).toBe(product.optionGroups[0].id);
        });

        // #6183 — a variant is listed in the Stores which list its Product, so an admin who may
        // edit the Product needs no rights in those Stores to add one
        it('lists a new variant in the other Stores of the Product without rights there', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            // Create a new option so we have a valid optionId for the variant
            const { createProductOption } = await adminClient.query(createProductOptionDocument, {
                input: {
                    productOptionGroupId: colorGroupId,
                    code: 'green',
                    translations: [{ languageCode: LanguageCode.en, name: 'Green' }],
                },
            });

            // A role with UpdateCatalog only on the default Store
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    description: 'default-store-catalog-admin',
                    code: 'default-store-catalog-admin',
                    permissions: [Permission.UpdateCatalog, Permission.ReadCatalog],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Limited',
                    lastName: 'Admin',
                    emailAddress: 'limited-admin@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                },
            });

            // The user lacks UpdateCatalog in the third Store, where the product is also listed
            await adminClient.asUserWithCredentials('limited-admin@test.com', 'test');
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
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
            productVariantGuard.assertSuccess(createProductVariants[0]);

            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: testProduct.id,
            });
            productGuard.assertSuccess(product);
            expect(product.variants.some(v => v.sku === 'CHAN-VAR-GREEN')).toBe(true);
        });

        afterAll(async () => {
            // Reset to super admin for subsequent test suites
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });
    });

    describe('updating Product in a sub-Store', () => {
        it(
            'throws if attempting to update a Product which is not listed in that Store',
            assertThrowsWithMessage(async () => {
                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_2',
                        translations: [{ languageCode: LanguageCode.en, name: 'xyz' }],
                    },
                });
            }, 'No Product with the id "2" could be found'),
        );
    });

    describe('querying products', () => {
        // https://github.com/vendurehq/vendure/issues/2924
        it('find by slug with multiple Stores', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);

            const { createProduct: secondStoreProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Store 2 Product',
                            slug: 'unique-slug',
                            description: 'Store 2 product',
                        },
                    ],
                },
            });

            expect(secondStoreProduct.slug).toBe('unique-slug');

            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);

            const { createProduct: thirdStoreProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Store 3 Product',
                            slug: 'unique-slug',
                            description: 'Store 3 product',
                        },
                    ],
                },
            });

            expect(thirdStoreProduct.slug).toBe('unique-slug');

            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { product: result1 } = await adminClient.query(getProductWithVariantsDocument, {
                slug: 'unique-slug',
            });
            expect(result1?.name).toBe('Store 2 Product');

            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { product: result2 } = await adminClient.query(getProductWithVariantsDocument, {
                slug: 'unique-slug',
            });
            expect(result2?.name).toBe('Store 3 Product');
        });
    });

    // OSS-666 — ProductVariantService.softDelete must be Store-scoped. Without it, an admin
    // scoped to one Store can soft-delete a ProductVariant that belongs only to another Store
    // (a cross-Store data-integrity bypass — the delete-path analogue of the #5043 guards).
    describe('cross-Store ProductVariant deletion protection', () => {
        let defaultOnlyVariantId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            // A product — and therefore its variant — that lives only in the default Store.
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

            // An administrator scoped to the second Store with delete permissions, set up globally
            // because a role assignment in another Store needs a global context.
            adminClient.setSalesChannelToken(null);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    description: 'second store deleter',
                    code: 'second-store-deleter',
                    permissions: [Permission.ReadCatalog, Permission.DeleteCatalog, Permission.DeleteProduct],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Deleter',
                    lastName: 'Two',
                    emailAddress: 'deleter2@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(secondStoreId) }],
                },
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        it(
            'a second-Store admin cannot delete a variant that lives only in the default Store',
            assertThrowsWithMessage(
                async () => {
                    await adminClient.asUserWithCredentials('deleter2@test.com', 'test');
                    adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                    await adminClient.query(deleteProductVariantDocument, { id: defaultOnlyVariantId });
                    // Deferred so `defaultOnlyVariantId` (set in beforeAll) is read at throw time, not
                    // at test-registration time when it is still undefined.
                },
                () =>
                    `No ProductVariant with the id "${defaultOnlyVariantId.replace(/^T_/, '')}" could be found`,
            ),
        );

        it('the variant still exists after the cross-Store delete attempt', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                options: { filter: { id: { eq: defaultOnlyVariantId } } },
            });
            expect(productVariants.items.map(v => v.id)).toEqual([defaultOnlyVariantId]);
        });

        it('the variant can still be deleted from its own (default) Store', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { deleteProductVariant } = await adminClient.query(deleteProductVariantDocument, {
                id: defaultOnlyVariantId,
            });
            expect(deleteProductVariant.result).toBe(DeletionResult.DELETED);
        });

        // The Store guard must not leak into the product-deletion cascade: deleting a Product is
        // a global operation and must still soft-delete every one of its variants, including any
        // that were individually unlisted from the deleting admin's Store.
        it('a Store-scoped product delete still cascades to a variant unlisted from that Store', async () => {
            await adminClient.asSuperAdmin();
            // The second Store owns the Product, its option group and its variants, so that its admin may
            // delete them.
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);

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
                    // Owned by the second Store, so that its admin may delete it.
                    owner: { kind: OwnerKind.STORE, storeId: secondStoreId },
                },
            });
            // Two variants (via an option group), so unlisting one from a Store leaves the other —
            // and therefore the product — listed in that Store.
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
                        // The owner Store sells in GBP, so the price goes to its GBP base list
                        prices: [{ currencyCode: CurrencyCode.GBP, price: 1000 }],
                        optionIds: [createProductOptionGroup.options[0].id],
                        translations: [{ languageCode: LanguageCode.en, name: 'Cascade S' }],
                    },
                    {
                        productId: createProduct.id,
                        sku: 'OSS-666-CASCADE-L',
                        // The owner Store sells in GBP, so the price goes to its GBP base list
                        prices: [{ currencyCode: CurrencyCode.GBP, price: 1000 }],
                        optionIds: [createProductOptionGroup.options[1].id],
                        translations: [{ languageCode: LanguageCode.en, name: 'Cascade L' }],
                    },
                ],
            });
            productVariantGuard.assertSuccess(createProductVariants[0]);
            productVariantGuard.assertSuccess(createProductVariants[1]);
            const stayingVariantId = createProductVariants[0].id;
            const removedVariantId = createProductVariants[1].id;

            // Unlist only the second variant from the second Store. The product stays in the
            // second Store (via the first variant) while the second variant is not listed there.
            await setVariantsListing([removedVariantId], secondStoreId, StoreListingStatus.NOT_LISTED);

            // A second-Store admin deletes the product. The cascade must still soft-delete
            // the unlisted variant rather than throwing.
            await adminClient.asUserWithCredentials('deleter2@test.com', 'test');
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { deleteProduct } = await adminClient.query(deleteProductDocument, {
                id: createProduct.id,
            });
            expect(deleteProduct.result).toBe(DeletionResult.DELETED);

            // Both variants — including the one unlisted from the second Store — were soft-deleted by the cascade.
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                options: { filter: { id: { in: [stayingVariantId, removedVariantId] } } },
            });
            expect(productVariants.items).toEqual([]);
        });

        it(
            'deleting an unknown variant id throws rather than reporting DELETED',
            assertThrowsWithMessage(async () => {
                await adminClient.asSuperAdmin();
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                await adminClient.query(deleteProductVariantDocument, { id: 'T_999999' });
            }, 'No ProductVariant with the id "999999" could be found'),
        );

        // deleteProductVariants is @Transaction()-wrapped, so a batch containing an id outside the
        // active Store is rejected in full rather than partially applied. Skipped on sqljs, whose
        // transaction rollback is a no-op (see database-transactions.e2e-spec.ts), so a partial
        // delete would persist and mask the guarantee this test asserts.
        it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
            'deleteProductVariants discards the whole batch when one id is not in the active Store',
            async () => {
                await adminClient.asSuperAdmin();
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

                // A variant which lives only in the default Store, plus one listed in the second Store as well.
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
                await setProductsListing([sharedProduct.id], secondStoreId, StoreListingStatus.LISTED);

                // A second-Store admin deletes both in one call. Only one of them is in the second Store.
                await adminClient.asUserWithCredentials('deleter2@test.com', 'test');
                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                await expect(
                    adminClient.query(deleteProductVariantsDocument, { ids: [sharedId, defaultOnlyId] }),
                ).rejects.toThrow('No ProductVariant with the id');

                // The batch was rejected in full: the variant the admin *could* have deleted survives.
                await adminClient.asSuperAdmin();
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                const { productVariants } = await adminClient.query(getProductVariantListDocument, {
                    options: { filter: { id: { in: [sharedId, defaultOnlyId] } } },
                });
                expect(productVariants.items.map(v => v.id).sort()).toEqual([sharedId, defaultOnlyId].sort());
            },
        );
    });

    // #5493 — listing in a Store must not fail on a soft-deleted ProductOption
    describe('listing in a Store when an option group has a soft-deleted option', () => {
        let productId: string;
        let optionGroupId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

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

        it('setProductsStoreListing succeeds', async () => {
            await setProductsListing([productId], thirdStoreId, StoreListingStatus.LISTED);
            expect((await getStoreIds(productId)).product).toContain(thirdStoreId);

            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, { id: productId });
            productGuard.assertSuccess(product);
            expect(product.optionGroups.map(g => g.id)).toEqual([optionGroupId]);
            expect(product.variants.map(v => v.sku)).toEqual(['SDO-L']);
            expect(product.variants[0].options.map(o => o.code)).toEqual(['sdo-large']);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });
    });

    // #5556 — listing a variant in a Store reads its options and option groups there
    describe('listing a ProductVariant in a Store with options', () => {
        let productId: string;
        let variantId: string;
        let blueVariantId: string;
        let optionId: string;
        let blueOptionId: string;
        let optionGroupId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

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

            // Both variants share the option group.
            await setVariantsListing([variantId, blueVariantId], secondStoreId, StoreListingStatus.LISTED);
        });

        afterAll(() => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        it('resolves the option group in the variant list of the target Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { productVariants } = await adminClient.query(getVariantListOptionGroupsDocument, {
                options: { filter: { sku: { in: ['VOC-RED', 'VOC-BLUE'] } }, sort: { sku: SortOrder.DESC } },
            });
            expect(productVariants.items).toEqual([
                { id: variantId, options: [{ id: optionId, group: { id: optionGroupId } }] },
                { id: blueVariantId, options: [{ id: blueOptionId, group: { id: optionGroupId } }] },
            ]);
        });

        it('skips a soft-deleted option and group referenced by an active variant', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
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

            await setVariantsListing([variantId], thirdStoreId, StoreListingStatus.LISTED);
            expect((await getStoreIds(productId)).variants).toEqual([
                expect.arrayContaining([DEFAULT_STORE_ID, secondStoreId, thirdStoreId]),
            ]);
            await setProductsListing([productId], thirdStoreId, StoreListingStatus.LISTED);
            expect((await getStoreIds(productId)).product).toEqual(
                expect.arrayContaining([DEFAULT_STORE_ID, secondStoreId, thirdStoreId]),
            );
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

const assignStockLocationsToStoresDocument = graphql(`
    mutation AssignStockLocationsToStores($input: StockLocationsToStoresInput!) {
        assignStockLocationsToStores(input: $input) {
            id
            name
        }
    }
`);

const setProductsStoreListingDocument = graphql(`
    mutation ProductStoreSetProductsListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
            storeCode
            status
        }
    }
`);

const setVariantsStoreListingDocument = graphql(`
    mutation ProductStoreSetVariantsListing($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
            storeCode
            status
        }
    }
`);

const productStoreIdsDocument = graphql(`
    query ProductStoreIds($id: ID!) {
        product(id: $id) {
            id
            storeIds
            variants {
                id
                storeIds
            }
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
