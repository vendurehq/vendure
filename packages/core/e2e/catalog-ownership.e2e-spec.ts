/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    GlobalFlag,
    LanguageCode,
    Permission,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { mergeConfig } from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createRoleDocument,
    duplicateEntityDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { globalScope, storeScope } from './utils/role-scope';

const ownedProductFragment = graphql(`
    fragment OwnedProduct on Product {
        id
        name
        owner {
            kind
            storeId
        }
        variants {
            id
            sku
        }
    }
`);

// The per-Store fields: a global context has no Store, so it can't read them. Use this where a
// Store context reads the product.
const storeOwnedProductFragment = graphql(`
    fragment StoreOwnedProduct on Product {
        id
        name
        storeListingStatus
        owner {
            kind
            storeId
        }
        variants {
            id
            sku
            price
            priceWithTax
        }
    }
`);

const createOwnedProductDocument = graphql(
    `
        mutation CreateOwnedProduct($input: CreateProductInput!) {
            createProduct(input: $input) {
                ...OwnedProduct
            }
        }
    `,
    [ownedProductFragment],
);

const updateOwnedProductDocument = graphql(
    `
        mutation UpdateOwnedProduct($input: UpdateProductInput!) {
            updateProduct(input: $input) {
                ...OwnedProduct
            }
        }
    `,
    [ownedProductFragment],
);

const getStoreOwnedProductDocument = graphql(
    `
        query GetStoreOwnedProduct($id: ID!) {
            product(id: $id) {
                ...StoreOwnedProduct
            }
        }
    `,
    [storeOwnedProductFragment],
);

const updateStoreOwnedProductDocument = graphql(
    `
        mutation UpdateStoreOwnedProduct($input: UpdateProductInput!) {
            updateProduct(input: $input) {
                ...StoreOwnedProduct
            }
        }
    `,
    [storeOwnedProductFragment],
);

const getOwnedProductDocument = graphql(
    `
        query GetOwnedProduct($id: ID!) {
            product(id: $id) {
                ...OwnedProduct
            }
        }
    `,
    [ownedProductFragment],
);

const deleteOwnedProductDocument = graphql(`
    mutation DeleteOwnedProduct($id: ID!) {
        deleteProduct(id: $id) {
            result
        }
    }
`);

const createVariantsDocument = graphql(`
    mutation CreateOwnedVariants($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
            sku
        }
    }
`);

const updateVariantsDocument = graphql(`
    mutation UpdateOwnedVariants($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
            sku
            priceWithTax
        }
    }
`);

const ownedOptionGroupFragment = graphql(`
    fragment OwnedOptionGroup on ProductOptionGroup {
        id
        code
        owner {
            kind
            storeId
        }
        options {
            id
            code
        }
    }
`);

const createOwnedOptionGroupDocument = graphql(
    `
        mutation CreateOwnedOptionGroup($input: CreateProductOptionGroupInput!) {
            createProductOptionGroup(input: $input) {
                ...OwnedOptionGroup
            }
        }
    `,
    [ownedOptionGroupFragment],
);

const getOwnedOptionGroupDocument = graphql(
    `
        query GetOwnedOptionGroup($id: ID!) {
            productOptionGroup(id: $id) {
                ...OwnedOptionGroup
            }
        }
    `,
    [ownedOptionGroupFragment],
);

const updateOwnedOptionGroupDocument = graphql(`
    mutation UpdateOwnedOptionGroup($input: UpdateProductOptionGroupInput!) {
        updateProductOptionGroup(input: $input) {
            id
            code
        }
    }
`);

const createOwnedOptionDocument = graphql(`
    mutation CreateOwnedOption($input: CreateProductOptionInput!) {
        createProductOption(input: $input) {
            id
            code
        }
    }
`);

const addOwnedOptionGroupDocument = graphql(`
    mutation AddOwnedOptionGroup($productId: ID!, $optionGroupId: ID!) {
        addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) {
            id
            optionGroups {
                id
            }
        }
    }
`);

// The fields the Dashboard's product and variant detail pages load and send back on save.
const dashboardProductDocument = graphql(`
    query DashboardProduct($id: ID!) {
        product(id: $id) {
            id
            enabled
            storeListingStatus
            featuredAsset {
                id
            }
            assets {
                id
            }
            facetValues {
                id
            }
            translations {
                id
                languageCode
                name
                slug
                description
            }
            variants {
                id
                enabled
                storeListingStatus
                sku
                options {
                    id
                }
                featuredAsset {
                    id
                }
                assets {
                    id
                }
                facetValues {
                    id
                }
                taxCategory {
                    id
                }
                price
                priceWithTax
                prices {
                    currencyCode
                    price
                }
                trackInventory
                outOfStockThreshold
                useStoreOutOfStockThreshold
                stockLevels {
                    stockOnHand
                    stockLocation {
                        id
                    }
                }
                translations {
                    id
                    languageCode
                    name
                }
            }
        }
    }
`);

const listOwnedOptionGroupsDocument = graphql(`
    query ListOwnedOptionGroups {
        productOptionGroups(options: { take: 100 }) {
            items {
                id
            }
            totalItems
        }
    }
`);

const listOwnedOptionsDocument = graphql(`
    query ListOwnedOptions {
        productOptions(options: { take: 100 }) {
            items {
                id
            }
            totalItems
        }
    }
`);

// The custom fields are only in this suite's config, so these documents are not typed.
const updateOptionGroupCustomFieldsDocument = gql`
    mutation UpdateOptionGroupCustomFields($input: UpdateProductOptionGroupInput!) {
        updateProductOptionGroup(input: $input) {
            id
            customFields {
                storeLabel
            }
        }
    }
`;

const updateOptionCustomFieldsDocument = gql`
    mutation UpdateOptionCustomFields($input: UpdateProductOptionInput!) {
        updateProductOption(input: $input) {
            id
            customFields {
                storeLabel
            }
        }
    }
`;

const updateProductTagsDocument = gql`
    mutation UpdateProductTags($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
            customFields {
                tags
            }
        }
    }
`;

const addOwnedItemToOrderDocument = shopGraphql(`
    mutation AddOwnedItemToOrder($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const getOrderOptionGroupsDocument = graphql(`
    query GetOwnedOrderOptionGroups($id: ID!) {
        order(id: $id) {
            id
            lines {
                productVariant {
                    id
                    options {
                        code
                        group {
                            code
                        }
                    }
                }
            }
        }
    }
`);

const deleteVariantDocument = graphql(`
    mutation DeleteOwnedVariant($id: ID!) {
        deleteProductVariant(id: $id) {
            result
        }
    }
`);

const removeOwnedOptionGroupDocument = graphql(`
    mutation RemoveOwnedOptionGroup($productId: ID!, $optionGroupId: ID!) {
        removeOptionGroupFromProduct(productId: $productId, optionGroupId: $optionGroupId) {
            ... on Product {
                id
            }
        }
    }
`);

const deleteOwnedOptionGroupDocument = graphql(`
    mutation DeleteOwnedOptionGroup($id: ID!) {
        deleteProductOptionGroup(id: $id) {
            result
        }
    }
`);

const updateOwnedOptionDocument = graphql(`
    mutation UpdateOwnedOption($input: UpdateProductOptionInput!) {
        updateProductOption(input: $input) {
            id
            code
        }
    }
`);

const deleteOwnedOptionDocument = graphql(`
    mutation DeleteOwnedOption($id: ID!) {
        deleteProductOption(id: $id) {
            result
        }
    }
`);

const setProductsStoreListingDocument = graphql(`
    mutation SetOwnedProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
            storeCode
            status
        }
    }
`);

const getProductOptionGroupsDocument = graphql(`
    query GetOwnedProductOptionGroups($id: ID!) {
        product(id: $id) {
            id
            owner {
                kind
                storeId
            }
            optionGroups {
                id
                code
                owner {
                    kind
                    storeId
                }
            }
            variants {
                id
                options {
                    id
                    code
                    groupId
                }
            }
        }
    }
`);

const shopProductOptionsDocument = shopGraphql(`
    query ShopOwnedProductOptions($id: ID!) {
        product(id: $id) {
            id
            optionGroups {
                id
                code
            }
            variants {
                id
                options {
                    code
                    group {
                        code
                    }
                }
            }
        }
    }
`);

/**
 * Owners of Products and ProductOptionGroups. The default Store stands for the global scope.
 */
describe('Catalog ownership: Products and ProductOptionGroups', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                Product: [{ name: 'tags', type: 'string', list: true, nullable: true }],
                ProductOptionGroup: [{ name: 'storeLabel', type: 'string', scope: 'store', nullable: true }],
                ProductOption: [{ name: 'storeLabel', type: 'string', scope: 'store', nullable: true }],
            },
        }),
    );
    const SECOND_STORE_TOKEN = 'ownership_second_store';
    const THIRD_STORE_TOKEN = 'ownership_third_store';
    const SECOND_STORE_ID = 'T_2';
    const THIRD_STORE_ID = 'T_3';
    const FORBIDDEN = 'You are not currently authorized to perform this action';

    const translations = (name: string) => [
        { languageCode: LanguageCode.en, name, slug: name.toLowerCase().replace(/ /g, '-'), description: '' },
    ];

    let globalProductId: string;
    let globalVariantId: string;
    let storeProductId: string;
    let storeShirtId: string;
    let giftLampId: string;
    let storeShirtVariantId: string;
    let globalGroupId: string;
    let storeGroupId: string;
    let globalOptionId: string;
    let storeOptionId: string;

    // Lists a Product in a Store, as a global administrator
    async function listProduct(
        productId: string,
        storeId: string,
        status: StoreListingStatus = StoreListingStatus.LISTED,
    ) {
        await adminClient.query(setProductsStoreListingDocument, {
            input: { productIds: [productId], storeIds: [storeId], status },
        });
    }

    async function asStoreAdmin() {
        await adminClient.asUserWithCredentials('store-admin@test.com', 'test');
        adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
    }

    async function asThirdStoreAdmin() {
        await adminClient.asUserWithCredentials('third-store-admin@test.com', 'test');
        adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
    }

    // Holds the catalog role in the default Store only. A request to the default Store checks
    // its permissions in that Store.
    async function asDefaultStoreAdmin() {
        await adminClient.asUserWithCredentials('default-store-admin@test.com', 'test');
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }

    async function asGlobalCatalogAdmin(token: string | null = null) {
        await adminClient.asUserWithCredentials('global-catalog@test.com', 'test');
        adminClient.setSalesChannelToken(token);
    }

    async function asGlobalAdmin(token: string | null = null) {
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(token);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const [code, token] of [
            ['ownership-second', SECOND_STORE_TOKEN],
            ['ownership-third', THIRD_STORE_TOKEN],
        ]) {
            await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
        }
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'ownership-store-admin',
                description: 'Store catalog admin',
                permissions: [
                    Permission.ReadCatalog,
                    Permission.CreateCatalog,
                    Permission.UpdateCatalog,
                    Permission.DeleteCatalog,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Store',
                lastName: 'Admin',
                emailAddress: 'store-admin@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(SECOND_STORE_ID) }],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Third',
                lastName: 'Admin',
                emailAddress: 'third-store-admin@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(THIRD_STORE_ID) }],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Default',
                lastName: 'Store',
                emailAddress: 'default-store-admin@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope('T_1') }],
            },
        });
        // Global admins which are not SuperAdmins: the role is assigned globally. A role in the
        // default Store does not make an administrator global. The second one also has
        // the role in the third Store.
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Global',
                lastName: 'Catalog',
                emailAddress: 'global-catalog@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: globalScope }],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Global',
                lastName: 'Third',
                emailAddress: 'global-third@test.com',
                password: 'test',
                roleAssignments: [
                    { roleId: createRole.id, scope: globalScope },
                    { roleId: createRole.id, scope: storeScope(THIRD_STORE_ID) },
                ],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('Product owners', () => {
        it('a global context creates a global product', async () => {
            await asGlobalAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: { translations: translations('Global Lamp') },
            });
            expect(createProduct.owner).toEqual({ kind: 'GLOBAL', storeId: null });
            globalProductId = createProduct.id;

            // A price belongs to a Store: the variant is added in the default Store
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { createProductVariants } = await adminClient.query(createVariantsDocument, {
                input: [
                    {
                        productId: globalProductId,
                        sku: 'GLOBAL-LAMP',
                        price: 1000,
                        translations: [{ languageCode: LanguageCode.en, name: 'Global Lamp' }],
                    },
                ],
            });
            globalVariantId = createProductVariants[0]!.id;
            await listProduct(globalProductId, SECOND_STORE_ID);
        });

        it('a Store context creates a product owned by the Store', async () => {
            await asStoreAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: { translations: translations('Store Lamp') },
            });
            expect(createProduct.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            storeProductId = createProduct.id;
        });

        it('the Store admin may edit and delete its own product', async () => {
            await asStoreAdmin();
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: storeProductId, translations: translations('Store Lamp Renamed') },
            });
            expect(updateProduct.name).toBe('Store Lamp Renamed');

            const { createProductVariants } = await adminClient.query(createVariantsDocument, {
                input: [
                    {
                        productId: storeProductId,
                        sku: 'STORE-LAMP',
                        price: 500,
                        translations: [{ languageCode: LanguageCode.en, name: 'Store Lamp' }],
                    },
                ],
            });
            expect(createProductVariants[0]!.sku).toBe('STORE-LAMP');
        });

        it(
            "a Store admin can't edit a global product's base data",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateOwnedProductDocument, {
                    input: { id: globalProductId, translations: translations('Hijacked Lamp') },
                });
            }, FORBIDDEN),
        );

        it('a Store admin may pause a global product and set its per-Store values', async () => {
            await asStoreAdmin();
            await listProduct(globalProductId, SECOND_STORE_ID, StoreListingStatus.PAUSED);
            const { product } = await adminClient.query(getStoreOwnedProductDocument, {
                id: globalProductId,
            });
            expect(product?.storeListingStatus).toBe(StoreListingStatus.PAUSED);
            expect(product?.name).toBe('Global Lamp');

            const { updateProductVariants } = await adminClient.query(updateVariantsDocument, {
                input: [{ id: globalVariantId, price: 1500 }],
            });
            // The second Store's prices include tax.
            expect(updateProductVariants[0]!.priceWithTax).toBe(1500);
        });

        it(
            "a Store admin can't change the SKU of a global product's variant",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateVariantsDocument, {
                    input: [{ id: globalVariantId, sku: 'HIJACKED' }],
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't add a variant to a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(createVariantsDocument, {
                    input: [
                        {
                            productId: globalProductId,
                            sku: 'GLOBAL-LAMP-2',
                            translations: [{ languageCode: LanguageCode.en, name: 'Second' }],
                        },
                    ],
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't delete a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(deleteOwnedProductDocument, { id: globalProductId });
            }, FORBIDDEN),
        );

        it('a global admin may edit a global product in a Store context', async () => {
            await asGlobalAdmin(SECOND_STORE_TOKEN);
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: globalProductId, translations: translations('Global Lamp Deluxe') },
            });
            expect(updateProduct.name).toBe('Global Lamp Deluxe');
        });

        describe('an admin with a role in the default Store only, in the default Store', () => {
            it('may read the catalog', async () => {
                await asDefaultStoreAdmin();
                const { product } = await adminClient.query(getOwnedProductDocument, { id: globalProductId });
                expect(product?.name).toBe('Global Lamp Deluxe');
            });

            it(
                "can't edit a global product's base data",
                assertThrowsWithMessage(async () => {
                    await asDefaultStoreAdmin();
                    await adminClient.query(updateOwnedProductDocument, {
                        input: { id: globalProductId, translations: translations('Hijacked Lamp') },
                    });
                }, FORBIDDEN),
            );

            it(
                "can't edit another Store's product",
                assertThrowsWithMessage(async () => {
                    await asDefaultStoreAdmin();
                    await adminClient.query(updateOwnedProductDocument, {
                        input: { id: storeProductId, translations: translations('Hijacked Lamp') },
                    });
                    // The default Store doesn't list the other Store's product, so it can't see it
                }, 'No Product with the id'),
            );

            it('creates a Store 1 product by default (not global), and cannot create a global product', async () => {
                await asDefaultStoreAdmin();
                const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                    input: { translations: translations('Default Store Lamp') },
                });
                expect(createProduct.owner).toEqual({
                    kind: 'STORE',
                    storeId: 'T_1',
                });
                // Clean up so later list counts stay unchanged
                await adminClient.query(deleteOwnedProductDocument, { id: createProduct.id });

                await assertThrowsWithMessage(async () => {
                    await adminClient.query(createOwnedProductDocument, {
                        input: {
                            translations: translations('Sneaky Default Lamp'),
                            owner: { kind: 'GLOBAL' },
                        },
                    });
                }, FORBIDDEN)();
            });

            it('a global admin which is not a SuperAdmin may edit the global product there', async () => {
                await asGlobalCatalogAdmin();
                const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                    input: { id: globalProductId, translations: translations('Global Lamp Deluxe') },
                });
                expect(updateProduct.name).toBe('Global Lamp Deluxe');
            });
        });

        it(
            "a Store admin can't create a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(createOwnedProductDocument, {
                    input: { translations: translations('Sneaky Lamp'), owner: { kind: 'GLOBAL' } },
                });
            }, FORBIDDEN),
        );

        it('a global admin may create a product for a Store', async () => {
            await asGlobalAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    translations: translations('Gift Lamp'),
                    owner: { kind: 'STORE', storeId: SECOND_STORE_ID },
                },
            });
            expect(createProduct.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });

            // The owner Store reads and edits it.
            await asStoreAdmin();
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: createProduct.id, translations: translations('Gift Lamp Wrapped') },
            });
            expect(updateProduct.name).toBe('Gift Lamp Wrapped');
            expect(updateProduct.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            giftLampId = createProduct.id;
        });

        it("a variant which a global admin adds to a Store's product is in the owner Store, with a price", async () => {
            // A price belongs to a Store, so the global admin works in the owner Store
            await asGlobalAdmin(SECOND_STORE_TOKEN);
            await adminClient.query(createVariantsDocument, {
                input: [
                    {
                        productId: giftLampId,
                        sku: 'GIFT-LAMP',
                        price: 900,
                        translations: [{ languageCode: LanguageCode.en, name: 'Gift Lamp' }],
                    },
                ],
            });

            // A Store's product is priced in its owner Store only: the global price lists don't
            // apply to it, and the default Store doesn't list it, so it has no price for it there.
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { product: inDefault } = await adminClient.query(getStoreOwnedProductDocument, {
                id: giftLampId,
            });
            expect(inDefault?.variants.find(v => v.sku === 'GIFT-LAMP')).toBeUndefined();

            await asStoreAdmin();
            const { product } = await adminClient.query(getStoreOwnedProductDocument, { id: giftLampId });
            const variant = product?.variants.find(v => v.sku === 'GIFT-LAMP');
            // The price is written to the owner Store's base list, whose prices include tax
            expect(variant?.priceWithTax).toBe(900);
        });

        it("a Store admin can't reorder a list custom field of a global product", async () => {
            await asGlobalAdmin();
            await adminClient.query(updateProductTagsDocument, {
                input: { id: globalProductId, customFields: { tags: ['bright', 'warm'] } },
            });

            await asStoreAdmin();
            const { updateProduct } = await adminClient.query(updateProductTagsDocument, {
                input: { id: globalProductId, customFields: { tags: ['bright', 'warm'] } },
            });
            expect(updateProduct.customFields.tags).toEqual(['bright', 'warm']);
            await expect(
                adminClient.query(updateProductTagsDocument, {
                    input: { id: globalProductId, customFields: { tags: ['warm', 'bright'] } },
                }),
            ).rejects.toThrow(FORBIDDEN);
        });

        it('a Store-owned product can be listed in another Store, which still cannot edit its base data', async () => {
            await asGlobalAdmin();
            await listProduct(storeProductId, THIRD_STORE_ID);
            await asThirdStoreAdmin();
            const { product } = await adminClient.query(getOwnedProductDocument, { id: storeProductId });
            expect(product?.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });

            await expect(
                adminClient.query(updateOwnedProductDocument, {
                    input: { id: storeProductId, translations: translations('Third Store Lamp') },
                }),
            ).rejects.toThrow(FORBIDDEN);

            // The listing Store pauses it there.
            await listProduct(storeProductId, THIRD_STORE_ID, StoreListingStatus.PAUSED);
            const { product: paused } = await adminClient.query(getStoreOwnedProductDocument, {
                id: storeProductId,
            });
            expect(paused?.storeListingStatus).toBe(StoreListingStatus.PAUSED);
        });

        it(
            "a Store admin can't change the shared stock settings of a global product's variant",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateVariantsDocument, {
                    input: [{ id: globalVariantId, trackInventory: GlobalFlag.FALSE }],
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't change the out-of-stock threshold of a global product's variant",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateVariantsDocument, {
                    input: [
                        { id: globalVariantId, outOfStockThreshold: 5, useStoreOutOfStockThreshold: false },
                    ],
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't delete a variant of a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(deleteVariantDocument, { id: globalVariantId });
            }, FORBIDDEN),
        );
    });

    describe('saving the Dashboard payload of a global product', () => {
        // T_1 comes from the fixture import, so it is global. It has assets, facet values and
        // variants with options.
        const fixtureProductId = 'T_1';

        beforeAll(async () => {
            await asGlobalAdmin();
            await listProduct(fixtureProductId, SECOND_STORE_ID);
        });

        it('a Store admin saves the full product form unchanged', async () => {
            await asStoreAdmin();
            const { product } = await adminClient.query(dashboardProductDocument, { id: fixtureProductId });
            if (!product) {
                throw new Error('The fixture product is not in the second Store');
            }
            const { updateProduct } = await adminClient.query(updateStoreOwnedProductDocument, {
                input: {
                    id: product.id,
                    enabled: product.enabled,
                    featuredAssetId: product.featuredAsset?.id,
                    assetIds: product.assets.map(a => a.id),
                    facetValueIds: product.facetValues.map(fv => fv.id),
                    translations: product.translations.map(t => ({
                        id: t.id,
                        languageCode: t.languageCode,
                        name: t.name,
                        slug: t.slug,
                        description: t.description,
                    })),
                },
            });
            expect(updateProduct.id).toBe(product.id);
        });

        it('a Store admin saves the full variant form with only the price changed', async () => {
            await asStoreAdmin();
            const { product } = await adminClient.query(dashboardProductDocument, { id: fixtureProductId });
            const variant = product?.variants[0];
            if (!variant) {
                throw new Error('The fixture variant is not in the second Store');
            }
            const { updateProductVariants } = await adminClient.query(updateVariantsDocument, {
                input: [
                    {
                        id: variant.id,
                        enabled: variant.enabled,
                        sku: variant.sku,
                        optionIds: variant.options.map(o => o.id),
                        featuredAssetId: variant.featuredAsset?.id,
                        assetIds: variant.assets.map(a => a.id),
                        facetValueIds: variant.facetValues.map(fv => fv.id),
                        taxCategoryId: variant.taxCategory.id,
                        price: variant.priceWithTax! + 100,
                        trackInventory: variant.trackInventory,
                        outOfStockThreshold: variant.outOfStockThreshold,
                        useStoreOutOfStockThreshold: variant.useStoreOutOfStockThreshold,
                        stockLevels: variant.stockLevels.map(sl => ({
                            stockOnHand: sl.stockOnHand,
                            stockLocationId: sl.stockLocation.id,
                        })),
                        translations: variant.translations.map(t => ({
                            id: t.id,
                            languageCode: t.languageCode,
                            name: t.name,
                        })),
                    },
                ],
            });
            expect(updateProductVariants[0]!.sku).toBe(variant.sku);
            // The second Store's prices include tax.
            expect(updateProductVariants[0]!.priceWithTax).toBe(variant.priceWithTax! + 100);
        });

        it(
            'a Store admin still cannot change a name through the full product form',
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                const { product } = await adminClient.query(dashboardProductDocument, {
                    id: fixtureProductId,
                });
                await adminClient.query(updateOwnedProductDocument, {
                    input: {
                        id: fixtureProductId,
                        enabled: product?.enabled,
                        translations: product?.translations.map(t => ({
                            id: t.id,
                            languageCode: t.languageCode,
                            name: `${t.name} (renamed)`,
                            slug: t.slug,
                            description: t.description,
                        })),
                    },
                });
            }, FORBIDDEN),
        );
    });

    describe('ProductOptionGroup owners', () => {
        it('option groups take their owner from the context', async () => {
            await asGlobalAdmin();
            const { createProductOptionGroup: globalGroup } = await adminClient.query(
                createOwnedOptionGroupDocument,
                {
                    input: {
                        code: 'global-colour',
                        translations: [{ languageCode: LanguageCode.en, name: 'Colour' }],
                        options: [
                            { code: 'red', translations: [{ languageCode: LanguageCode.en, name: 'Red' }] },
                        ],
                    },
                },
            );
            expect(globalGroup.owner).toEqual({ kind: 'GLOBAL', storeId: null });
            globalGroupId = globalGroup.id;
            globalOptionId = globalGroup.options[0].id;

            await asStoreAdmin();
            const { createProductOptionGroup: storeGroup } = await adminClient.query(
                createOwnedOptionGroupDocument,
                {
                    input: {
                        code: 'store-size',
                        translations: [{ languageCode: LanguageCode.en, name: 'Size' }],
                        options: [
                            { code: 'small', translations: [{ languageCode: LanguageCode.en, name: 'S' }] },
                        ],
                    },
                },
            );
            expect(storeGroup.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            storeGroupId = storeGroup.id;
            storeOptionId = storeGroup.options[0].id;
        });

        it('a Store product may use global option groups and its own Store groups', async () => {
            await asStoreAdmin();
            const { addOptionGroupToProduct: withGlobal } = await adminClient.query(
                addOwnedOptionGroupDocument,
                { productId: storeProductId, optionGroupId: globalGroupId },
            );
            expect(withGlobal.optionGroups.map(g => g.id)).toContain(globalGroupId);
            const { addOptionGroupToProduct: withStore } = await adminClient.query(
                addOwnedOptionGroupDocument,
                { productId: storeProductId, optionGroupId: storeGroupId },
            );
            expect(withStore.optionGroups.map(g => g.id)).toContain(storeGroupId);
        });

        it(
            "a global product can't use a Store-owned option group",
            assertThrowsWithMessage(async () => {
                await asGlobalAdmin(SECOND_STORE_TOKEN);
                await adminClient.query(addOwnedOptionGroupDocument, {
                    productId: globalProductId,
                    optionGroupId: storeGroupId,
                });
            }, 'belongs to another owner'),
        );

        it(
            "a Store admin can't edit a global option group",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateOwnedOptionGroupDocument, {
                    input: { id: globalGroupId, code: 'hijacked' },
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't add an option to a global option group",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(createOwnedOptionDocument, {
                    input: {
                        productOptionGroupId: globalGroupId,
                        code: 'green',
                        translations: [{ languageCode: LanguageCode.en, name: 'Green' }],
                    },
                });
            }, FORBIDDEN),
        );

        it('the Store admin may edit its own option group', async () => {
            await asStoreAdmin();
            const { updateProductOptionGroup } = await adminClient.query(updateOwnedOptionGroupDocument, {
                input: { id: storeGroupId, code: 'store-size-renamed' },
            });
            expect(updateProductOptionGroup.code).toBe('store-size-renamed');
        });

        it(
            "a Store admin can't remove an option group from a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(removeOwnedOptionGroupDocument, {
                    productId: globalProductId,
                    optionGroupId: globalGroupId,
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't delete a global option group",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(deleteOwnedOptionGroupDocument, { id: globalGroupId });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't edit an option of a global option group",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateOwnedOptionDocument, {
                    input: { id: globalOptionId, code: 'hijacked' },
                });
            }, FORBIDDEN),
        );

        it(
            "a Store admin can't delete an option of a global option group",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(deleteOwnedOptionDocument, { id: globalOptionId });
            }, FORBIDDEN),
        );

        it('a global admin may create an option group for a Store, which that Store then edits', async () => {
            await asGlobalAdmin();
            const { createProductOptionGroup } = await adminClient.query(createOwnedOptionGroupDocument, {
                input: {
                    code: 'gift-wrap',
                    owner: { kind: 'STORE', storeId: SECOND_STORE_ID },
                    translations: [{ languageCode: LanguageCode.en, name: 'Gift wrap' }],
                    options: [
                        { code: 'paper', translations: [{ languageCode: LanguageCode.en, name: 'Paper' }] },
                    ],
                },
            });
            expect(createProductOptionGroup.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            expect(createProductOptionGroup.options.map(o => o.code)).toEqual(['paper']);

            await asStoreAdmin();
            const { productOptionGroup } = await adminClient.query(getOwnedOptionGroupDocument, {
                id: createProductOptionGroup.id,
            });
            expect(productOptionGroup?.code).toBe('gift-wrap');
            const { updateProductOptionGroup } = await adminClient.query(updateOwnedOptionGroupDocument, {
                input: { id: createProductOptionGroup.id, code: 'gift-wrapping' },
            });
            expect(updateProductOptionGroup.code).toBe('gift-wrapping');
            const { updateProductOption } = await adminClient.query(updateOwnedOptionDocument, {
                input: { id: createProductOptionGroup.options[0].id, code: 'kraft-paper' },
            });
            expect(updateProductOption.code).toBe('kraft-paper');
        });

        it("a variant of the Store's product uses the Store's option group", async () => {
            await asStoreAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: { translations: translations('Store Shirt') },
            });
            storeShirtId = createProduct.id;
            for (const optionGroupId of [globalGroupId, storeGroupId]) {
                await adminClient.query(addOwnedOptionGroupDocument, {
                    productId: storeShirtId,
                    optionGroupId,
                });
            }
            const { createProductVariants } = await adminClient.query(createVariantsDocument, {
                input: [
                    {
                        productId: storeShirtId,
                        sku: 'STORE-SHIRT-RED-S',
                        trackInventory: GlobalFlag.FALSE,
                        price: 700,
                        optionIds: [globalOptionId, storeOptionId],
                        translations: [{ languageCode: LanguageCode.en, name: 'Store Shirt red S' }],
                    },
                ],
            });
            expect(createProductVariants[0]!.sku).toBe('STORE-SHIRT-RED-S');
            storeShirtVariantId = createProductVariants[0]!.id;
            // Lists the product with its new variant and option groups in the third Store.
            await asGlobalAdmin();
            await listProduct(storeShirtId, THIRD_STORE_ID);
        });

        // The variant is on sale in the Stores which price it: its owner and the Store it is assigned to
        it("the Shop API of another Store resolves a Store product's option groups", async () => {
            shopClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { product } = await shopClient.query(shopProductOptionsDocument, { id: storeShirtId });
            expect(product?.optionGroups.map(g => g.code).sort()).toEqual([
                'global-colour',
                'store-size-renamed',
            ]);
            const variant = product?.variants.find(v => v.options.length > 0);
            expect(variant?.options.map(o => o.group.code).sort()).toEqual([
                'global-colour',
                'store-size-renamed',
            ]);
        });

        it("a Store which lists another Store's product reads that product's option groups", async () => {
            await asThirdStoreAdmin();
            const { productOptionGroup } = await adminClient.query(getOwnedOptionGroupDocument, {
                id: storeGroupId,
            });
            expect(productOptionGroup?.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            const { product } = await adminClient.query(getProductOptionGroupsDocument, {
                id: storeShirtId,
            });
            expect(product?.optionGroups.map(g => g.id)).toContain(storeGroupId);

            // The lists follow the same rule as the single lookups.
            const { productOptionGroups } = await adminClient.query(listOwnedOptionGroupsDocument);
            expect(productOptionGroups.items.map(g => g.id)).toContain(storeGroupId);
            expect(productOptionGroups.totalItems).toBe(productOptionGroups.items.length);
            const { productOptions } = await adminClient.query(listOwnedOptionsDocument);
            expect(productOptions.items.map(o => o.id)).toContain(storeOptionId);
            expect(productOptions.totalItems).toBe(productOptions.items.length);
        });

        it(
            "a Store which lists another Store's product can't edit that product's option groups",
            assertThrowsWithMessage(async () => {
                await asThirdStoreAdmin();
                await adminClient.query(updateOwnedOptionGroupDocument, {
                    input: { id: storeGroupId, code: 'third-store-size' },
                });
            }, FORBIDDEN),
        );

        it("a Store-owned option group which no product in another Store uses isn't readable there", async () => {
            await asStoreAdmin();
            const { createProductOptionGroup } = await adminClient.query(createOwnedOptionGroupDocument, {
                input: {
                    code: 'store-unused',
                    translations: [{ languageCode: LanguageCode.en, name: 'Unused' }],
                    options: [],
                },
            });
            await asGlobalAdmin();
            const { productOptionGroup: inGlobal } = await adminClient.query(getOwnedOptionGroupDocument, {
                id: createProductOptionGroup.id,
            });
            expect(inGlobal?.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });

            await asThirdStoreAdmin();
            const { productOptionGroup } = await adminClient.query(getOwnedOptionGroupDocument, {
                id: createProductOptionGroup.id,
            });
            expect(productOptionGroup).toBeNull();
            const { productOptionGroups } = await adminClient.query(listOwnedOptionGroupsDocument);
            expect(productOptionGroups.items.map(g => g.id)).not.toContain(createProductOptionGroup.id);
        });

        // The values live in the Store's own value rows: the first write inserts the row
        it('a Store admin may set the Store-scoped custom fields of a global option group and option', async () => {
            await asStoreAdmin();
            const { updateProductOptionGroup } = await adminClient.query(
                updateOptionGroupCustomFieldsDocument,
                {
                    input: { id: globalGroupId, customFields: { storeLabel: 'Shade' } },
                },
            );
            expect(updateProductOptionGroup.customFields.storeLabel).toBe('Shade');
            const { updateProductOption } = await adminClient.query(updateOptionCustomFieldsDocument, {
                input: { id: globalOptionId, customFields: { storeLabel: 'Crimson' } },
            });
            expect(updateProductOption.customFields.storeLabel).toBe('Crimson');
        });
    });

    describe('duplicating a product', () => {
        async function duplicate(productId: string) {
            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Product',
                    entityId: productId,
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'true' }],
                    },
                },
            });
            if (!('newEntityId' in duplicateEntity) || !duplicateEntity.newEntityId) {
                throw new Error(`Duplication failed: ${JSON.stringify(duplicateEntity)}`);
            }
            const { product } = await adminClient.query(getProductOptionGroupsDocument, {
                id: duplicateEntity.newEntityId,
            });
            if (!product) {
                throw new Error('The copy is not readable');
            }
            return product;
        }

        it("a Store which lists another Store's product gets its own copy, with copies of that Store's option groups", async () => {
            await asThirdStoreAdmin();
            const copy = await duplicate(storeShirtId);
            expect(copy.owner).toEqual({ kind: 'STORE', storeId: THIRD_STORE_ID });

            const sharedGroup = copy.optionGroups.find(g => g.code === 'global-colour');
            expect(sharedGroup?.id).toBe(globalGroupId);
            const copiedGroup = copy.optionGroups.find(g => g.code === 'store-size-renamed');
            expect(copiedGroup?.id).not.toBe(storeGroupId);
            expect(copiedGroup?.owner).toEqual({ kind: 'STORE', storeId: THIRD_STORE_ID });

            const variant = copy.variants.find(v => v.options.length > 0);
            expect(variant?.options.map(o => o.groupId).sort()).toEqual(
                [globalGroupId, copiedGroup?.id].sort(),
            );
        });

        it("a global admin's copy keeps the owner and the option groups of the source", async () => {
            // Copying the variants prices them, so the admin works in the Store of the product
            await asGlobalAdmin(SECOND_STORE_TOKEN);
            const copy = await duplicate(storeShirtId);
            expect(copy.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            expect(copy.optionGroups.map(g => g.id).sort()).toEqual([globalGroupId, storeGroupId].sort());

            // The owner Store reads and edits the copy.
            await asStoreAdmin();
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: copy.id, translations: translations('Store Shirt Copy') },
            });
            expect(updateProduct.name).toBe('Store Shirt Copy');
            const { product } = await adminClient.query(getOwnedProductDocument, { id: copy.id });
            expect(product?.variants.map(v => v.sku)).toEqual(['STORE-SHIRT-RED-S-copy']);
        });
    });

    describe('a global admin which is not a SuperAdmin', () => {
        let productId: string;

        it('creates a product for a Store and adds a variant, which the Store reads with a price', async () => {
            await asGlobalCatalogAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    translations: translations('Desk Lamp'),
                    owner: { kind: 'STORE', storeId: SECOND_STORE_ID },
                },
            });
            expect(createProduct.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            productId = createProduct.id;
            // The admin has no role in the owner Store, and the variant still goes there. A price
            // belongs to a Store, so the admin adds it in the owner Store.
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            await adminClient.query(createVariantsDocument, {
                input: [
                    {
                        productId,
                        sku: 'DESK-LAMP',
                        price: 1200,
                        translations: [{ languageCode: LanguageCode.en, name: 'Desk Lamp' }],
                    },
                ],
            });

            await asStoreAdmin();
            const { product } = await adminClient.query(getOwnedProductDocument, { id: productId });
            expect(product?.variants.map(v => v.sku)).toEqual(['DESK-LAMP']);
        });

        it("edits another Store's product in a Store context", async () => {
            await adminClient.asUserWithCredentials('global-third@test.com', 'test');
            adminClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: storeProductId, translations: translations('Store Lamp Edited Globally') },
            });
            expect(updateProduct.name).toBe('Store Lamp Edited Globally');
            expect(updateProduct.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
        });

        it("duplicates a Store's product, and the copy keeps its owner and reaches the Store with its variants", async () => {
            await asGlobalCatalogAdmin(SECOND_STORE_TOKEN);
            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Product',
                    entityId: productId,
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'true' }],
                    },
                },
            });
            if (!('newEntityId' in duplicateEntity) || !duplicateEntity.newEntityId) {
                throw new Error(`Duplication failed: ${JSON.stringify(duplicateEntity)}`);
            }

            await asStoreAdmin();
            const { product } = await adminClient.query(getOwnedProductDocument, {
                id: duplicateEntity.newEntityId,
            });
            expect(product?.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
            expect(product?.variants.map(v => v.sku)).toEqual(['DESK-LAMP-copy']);
        });
    });

    describe('order history after a product is deleted', () => {
        it("an old order line in the listing Store still resolves the variant's option groups", async () => {
            shopClient.setSalesChannelToken(THIRD_STORE_TOKEN);
            const { addItemToOrder } = await shopClient.query(addOwnedItemToOrderDocument, {
                productVariantId: storeShirtVariantId,
                quantity: 1,
            });
            if (!('id' in addItemToOrder)) {
                throw new Error(`Could not add the item: ${JSON.stringify(addItemToOrder)}`);
            }

            await asGlobalAdmin();
            await adminClient.query(deleteOwnedProductDocument, { id: storeShirtId });

            // The third Store's catalog admin can't read orders, so a SuperAdmin reads it in that Store.
            await asGlobalAdmin(THIRD_STORE_TOKEN);
            const { order } = await adminClient.query(getOrderOptionGroupsDocument, {
                id: addItemToOrder.id,
            });
            const groupCodes = order?.lines[0].productVariant.options.map(o => o.group.code).sort();
            expect(groupCodes).toEqual(['global-colour', 'store-size-renamed']);
        });
    });
});
