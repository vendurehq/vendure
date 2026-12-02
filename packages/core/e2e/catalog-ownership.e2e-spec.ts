import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    assignProductOptionGroupsToChannelDocument,
    assignProductToChannelDocument,
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

const ownedProductFragment = graphql(`
    fragment OwnedProduct on Product {
        id
        name
        enabledInChannel
        owner {
            kind
            storeId
        }
        variants {
            id
            sku
            price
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

/**
 * Owners of Products and ProductOptionGroups, part of the v4 Channel redesign. Under the Channel
 * shim, each Channel has a Store with the Channel's id, and the default Channel stands for the
 * global scope.
 */
describe('Catalog ownership: Products and ProductOptionGroups', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const SECOND_CHANNEL_TOKEN = 'ownership_second_channel';
    const THIRD_CHANNEL_TOKEN = 'ownership_third_channel';
    const SECOND_STORE_ID = 'T_2';

    const translations = (name: string) => [
        { languageCode: LanguageCode.en, name, slug: name.toLowerCase().replace(/ /g, '-'), description: '' },
    ];

    let globalProductId: string;
    let globalVariantId: string;
    let storeProductId: string;
    let globalGroupId: string;
    let storeGroupId: string;

    async function asStoreAdmin() {
        await adminClient.asUserWithCredentials('store-admin@test.com', 'test');
        adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
    }

    async function asGlobalAdmin(token = E2E_DEFAULT_CHANNEL_TOKEN) {
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(token);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const [code, token] of [
            ['ownership-second', SECOND_CHANNEL_TOKEN],
            ['ownership-third', THIRD_CHANNEL_TOKEN],
        ]) {
            await adminClient.query(createChannelDocument, {
                input: {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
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
                roleAssignments: [{ roleId: createRole.id, channelId: SECOND_STORE_ID }],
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
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: SECOND_STORE_ID, productIds: [globalProductId] },
            });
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
            }, 'You are not currently authorized to perform this action'),
        );

        it('a Store admin may set the per-Store values of a global product', async () => {
            await asStoreAdmin();
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: globalProductId, enabledInChannel: false },
            });
            expect(updateProduct.enabledInChannel).toBe(false);
            expect(updateProduct.name).toBe('Global Lamp');

            const { updateProductVariants } = await adminClient.query(updateVariantsDocument, {
                input: [{ id: globalVariantId, price: 1500 }],
            });
            // The second channel's prices include tax.
            expect(updateProductVariants[0]!.priceWithTax).toBe(1500);
        });

        it(
            "a Store admin can't change the SKU of a global product's variant",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(updateVariantsDocument, {
                    input: [{ id: globalVariantId, sku: 'HIJACKED' }],
                });
            }, 'You are not currently authorized to perform this action'),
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
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            "a Store admin can't delete a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(deleteOwnedProductDocument, { id: globalProductId });
            }, 'You are not currently authorized to perform this action'),
        );

        it('a global admin may edit a global product in a Store context', async () => {
            await asGlobalAdmin(SECOND_CHANNEL_TOKEN);
            const { updateProduct } = await adminClient.query(updateOwnedProductDocument, {
                input: { id: globalProductId, translations: translations('Global Lamp Deluxe') },
            });
            expect(updateProduct.name).toBe('Global Lamp Deluxe');
        });

        it(
            "a Store admin can't create a global product",
            assertThrowsWithMessage(async () => {
                await asStoreAdmin();
                await adminClient.query(createOwnedProductDocument, {
                    input: { translations: translations('Sneaky Lamp'), owner: { kind: 'GLOBAL' } },
                });
            }, 'You are not currently authorized to perform this action'),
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
        });

        it('a Store-owned product can be listed in another Store, which still cannot edit it', async () => {
            await asGlobalAdmin();
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: 'T_3', productIds: [storeProductId] },
            });
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getOwnedProductDocument, { id: storeProductId });
            expect(product?.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
        });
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
            await adminClient.query(assignProductOptionGroupsToChannelDocument, {
                input: { channelId: SECOND_STORE_ID, productOptionGroupIds: [globalGroupId] },
            });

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
                await asGlobalAdmin(SECOND_CHANNEL_TOKEN);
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
            }, 'You are not currently authorized to perform this action'),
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
            }, 'You are not currently authorized to perform this action'),
        );

        it('the Store admin may edit its own option group', async () => {
            await asStoreAdmin();
            const { updateProductOptionGroup } = await adminClient.query(updateOwnedOptionGroupDocument, {
                input: { id: storeGroupId, code: 'store-size-renamed' },
            });
            expect(updateProductOptionGroup.code).toBe('store-size-renamed');
        });

        it('a Store-owned option group is not visible in another Store, even when assigned to it', async () => {
            await asGlobalAdmin();
            await adminClient.query(assignProductOptionGroupsToChannelDocument, {
                input: { channelId: 'T_3', productOptionGroupIds: [storeGroupId] },
            });
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);
            const { productOptionGroup } = await adminClient.query(getOwnedOptionGroupDocument, {
                id: storeGroupId,
            });
            expect(productOptionGroup).toBeNull();

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { productOptionGroup: inGlobal } = await adminClient.query(getOwnedOptionGroupDocument, {
                id: storeGroupId,
            });
            expect(inGlobal?.owner).toEqual({ kind: 'STORE', storeId: SECOND_STORE_ID });
        });
    });
});
