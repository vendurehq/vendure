import {
    CurrencyCode,
    LanguageCode,
    StoreGlobalCatalog as StoreGlobalCatalogInput,
} from '@vendure/common/lib/generated-types';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import { createChannelDocument } from './graphql/shared-definitions';

// P1-5: slugs are unique per Store, including the global products and collections it lists.
// SKUs are unique per owner.
describe('Slug and SKU uniqueness per Store', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const ALL_TOKEN = 'scope-all';
    const SELECTED_TOKEN = 'scope-selected';
    const OTHER_TOKEN = 'scope-other';

    const updateChannel = graphql(`
        mutation ScopeUpdateChannel($input: UpdateChannelInput!) {
            updateChannel(input: $input) {
                ... on Channel {
                    id
                }
            }
        }
    `);
    const createProduct = graphql(`
        mutation ScopeCreateProduct($input: CreateProductInput!) {
            createProduct(input: $input) {
                id
                slug
            }
        }
    `);
    const updateProduct = graphql(`
        mutation ScopeUpdateProduct($input: UpdateProductInput!) {
            updateProduct(input: $input) {
                id
                slug
            }
        }
    `);
    const productBySlug = graphql(`
        query ScopeProductBySlug($slug: String!) {
            product(slug: $slug) {
                id
            }
        }
    `);
    const createCollection = graphql(`
        mutation ScopeCreateCollection($input: CreateCollectionInput!) {
            createCollection(input: $input) {
                id
                slug
            }
        }
    `);
    const slugForEntity = graphql(`
        query ScopeSlugForEntity($input: SlugForEntityInput!) {
            slugForEntity(input: $input)
        }
    `);
    const createVariants = graphql(`
        mutation ScopeCreateVariants($input: [CreateProductVariantInput!]!) {
            createProductVariants(input: $input) {
                id
                sku
            }
        }
    `);
    const updateVariants = graphql(`
        mutation ScopeUpdateVariants($input: [UpdateProductVariantInput!]!) {
            updateProductVariants(input: $input) {
                id
                sku
            }
        }
    `);
    const deleteVariant = graphql(`
        mutation ScopeDeleteVariant($id: ID!) {
            deleteProductVariant(id: $id) {
                result
            }
        }
    `);
    const duplicateEntity = graphql(`
        mutation ScopeDuplicate($input: DuplicateEntityInput!) {
            duplicateEntity(input: $input) {
                ... on DuplicateEntitySuccess {
                    newEntityId
                }
                ... on DuplicateEntityError {
                    message
                    duplicationError
                }
            }
        }
    `);
    const variantSkus = graphql(`
        query ScopeVariantSkus($id: ID!) {
            product(id: $id) {
                variants {
                    sku
                }
            }
        }
    `);

    const translations = (slug: string) => [
        { languageCode: LanguageCode.en, name: slug, slug, description: '' },
    ];

    async function newProduct(token: string, slug: string) {
        adminClient.setChannelToken(token);
        const { createProduct: p } = await adminClient.query(createProduct, {
            input: { translations: translations(slug) },
        });
        return p;
    }

    async function newCollection(token: string, slug: string) {
        adminClient.setChannelToken(token);
        const { createCollection: c } = await adminClient.query(createCollection, {
            input: { filters: [], translations: translations(slug) },
        });
        return c;
    }

    async function rename(token: string, id: string, slug: string) {
        adminClient.setChannelToken(token);
        return adminClient.query(updateProduct, {
            input: { id, translations: [{ languageCode: LanguageCode.en, slug }] },
        });
    }

    async function newVariant(token: string, productId: string, sku: string) {
        adminClient.setChannelToken(token);
        const { createProductVariants } = await adminClient.query(createVariants, {
            input: [{ productId, sku, translations: [{ languageCode: LanguageCode.en, name: sku }] }],
        });
        return createProductVariants[0] as { id: string; sku: string };
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const token of [ALL_TOKEN, SELECTED_TOKEN, OTHER_TOKEN]) {
            const { createChannel } = await adminClient.query(createChannelDocument, {
                input: {
                    code: token,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            });
            if (token === ALL_TOKEN) {
                await adminClient.query(updateChannel, {
                    input: {
                        id: (createChannel as any).id,
                        globalCatalog: StoreGlobalCatalogInput.ALL,
                    },
                });
            }
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('slugs', () => {
        it('a Store product cannot take the slug of a global product listed in the Store', async () => {
            await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'global-chair');
            expect((await newProduct(ALL_TOKEN, 'global-chair')).slug).toBe('global-chair-2');
            // The SELECTED Store does not list it
            expect((await newProduct(SELECTED_TOKEN, 'global-chair')).slug).toBe('global-chair');
        });

        it('renaming a global product names the Store in which it clashes', async () => {
            await newProduct(ALL_TOKEN, 'store-lamp');
            const global = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'plain-lamp');
            await expect(rename(E2E_DEFAULT_CHANNEL_TOKEN, global.id, 'store-lamp')).rejects.toThrow(
                `The slug "store-lamp" is already used in the Store "${ALL_TOKEN}"`,
            );
        });

        it('creating a global product with the slug of a Store product names the Store', async () => {
            await newProduct(ALL_TOKEN, 'store-desk');
            await expect(newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'store-desk')).rejects.toThrow(ALL_TOKEN);
        });

        it('a global product may take the slug of a Store which does not list it', async () => {
            await newProduct(OTHER_TOKEN, 'other-sofa');
            // Only the Stores which list a global product count. The ALL Store has no such slug.
            const global = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'other-sofa');
            expect(global.slug).toBe('other-sofa');
        });

        it('two global products listed in the same Store get a suffix', async () => {
            await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'global-twin');
            expect((await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'global-twin')).slug).toBe('global-twin-2');
        });

        it('a global context finds the global product before a Store product', async () => {
            // The Store product is older
            await newProduct(OTHER_TOKEN, 'find-me');
            const global = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'find-me');
            expect(global.slug).toBe('find-me');
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            expect((await adminClient.query(productBySlug, { slug: 'find-me' })).product?.id).toBe(global.id);
        });

        it('slugForEntity counts the global products the Store lists', async () => {
            await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'suggest-me');
            const suggest = async (token: string) => {
                adminClient.setChannelToken(token);
                const result = await adminClient.query(slugForEntity, {
                    input: { entityName: 'Product', fieldName: 'slug', inputValue: 'suggest me' },
                });
                return result.slugForEntity;
            };
            expect(await suggest(ALL_TOKEN)).toBe('suggest-me-1');
            expect(await suggest(SELECTED_TOKEN)).toBe('suggest-me');
        });

        it('collections follow the same rules', async () => {
            await newCollection(E2E_DEFAULT_CHANNEL_TOKEN, 'global-sale');
            expect((await newCollection(ALL_TOKEN, 'global-sale')).slug).toBe('global-sale-2');
            await newCollection(ALL_TOKEN, 'store-sale');
            await expect(newCollection(E2E_DEFAULT_CHANNEL_TOKEN, 'store-sale')).rejects.toThrow(ALL_TOKEN);
        });
    });

    describe('SKUs', () => {
        let inAll: string;
        let inSelected: string;
        let global: string;

        beforeAll(async () => {
            inAll = (await newProduct(ALL_TOKEN, 'sku-all')).id;
            inSelected = (await newProduct(SELECTED_TOKEN, 'sku-selected')).id;
            global = (await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'sku-global')).id;
        });

        it('two Stores, and global data, can use the same SKU', async () => {
            expect((await newVariant(ALL_TOKEN, inAll, 'SHARED')).sku).toBe('SHARED');
            expect((await newVariant(SELECTED_TOKEN, inSelected, 'SHARED')).sku).toBe('SHARED');
            expect((await newVariant(E2E_DEFAULT_CHANNEL_TOKEN, global, 'SHARED')).sku).toBe('SHARED');
        });

        it('a SKU is unique within a Store and within global data', async () => {
            const other = (await newProduct(ALL_TOKEN, 'sku-all-other')).id;
            await expect(newVariant(ALL_TOKEN, other, 'SHARED')).rejects.toThrow('SHARED');
            const otherGlobal = (await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'sku-global-other')).id;
            await expect(newVariant(E2E_DEFAULT_CHANNEL_TOKEN, otherGlobal, 'SHARED')).rejects.toThrow(
                'SHARED',
            );
        });

        it('checks a changed SKU, and a deleted variant frees its SKU', async () => {
            const productId = (await newProduct(ALL_TOKEN, 'sku-update')).id;
            const variant = await newVariant(ALL_TOKEN, productId, 'MINE');
            const update = (sku: string) =>
                adminClient.query(updateVariants, { input: [{ id: variant.id, sku }] });
            await expect(update('SHARED')).rejects.toThrow('SHARED');
            await update('MINE');
            await update('RENAMED');
            await adminClient.query(deleteVariant, { id: variant.id });
            const next = (await newProduct(ALL_TOKEN, 'sku-reuse')).id;
            expect((await newVariant(ALL_TOKEN, next, 'RENAMED')).sku).toBe('RENAMED');
        });

        it('duplicating a product twice numbers the copied SKUs', async () => {
            const productId = (await newProduct(ALL_TOKEN, 'sku-duplicate')).id;
            await newVariant(ALL_TOKEN, productId, 'DUP');
            const duplicate = async () => {
                const { duplicateEntity: result } = await adminClient.query(duplicateEntity, {
                    input: {
                        entityName: 'Product',
                        entityId: productId,
                        duplicatorInput: {
                            code: 'product-duplicator',
                            arguments: [{ name: 'includeVariants', value: 'true' }],
                        },
                    },
                });
                const { product } = await adminClient.query(variantSkus, {
                    id: (result as { newEntityId: string }).newEntityId,
                });
                return product?.variants.map(v => v.sku);
            };
            expect(await duplicate()).toEqual(['DUP-copy']);
            expect(await duplicate()).toEqual(['DUP-copy-2']);
        });
    });
});
