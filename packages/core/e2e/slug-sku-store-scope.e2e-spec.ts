import {
    CurrencyCode,
    LanguageCode,
    StoreGlobalCatalog as StoreGlobalCatalogInput,
} from '@vendure/common/lib/generated-types';
import { Product, ProductVariant, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import { createChannelDocument } from './graphql/shared-definitions';

// Slugs are unique per Store, including the global products and collections it lists.
// SKUs are unique per owner.
describe('Slug and SKU uniqueness per Store', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const ALL_TOKEN = 'scope-all';
    const SELECTED_TOKEN = 'scope-selected';
    const OTHER_TOKEN = 'scope-other';

    const channelIds: Record<string, string> = {};
    const assignProducts = graphql(`
        mutation ScopeAssignProducts($input: AssignProductsToChannelInput!) {
            assignProductsToChannel(input: $input) {
                id
            }
        }
    `);
    const productSlug = graphql(`
        query ScopeProductSlug($id: ID!) {
            product(id: $id) {
                slug
            }
        }
    `);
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

    const slugTaken = (slug: string) =>
        `The slug "${slug}" is already used in these Stores: ${ALL_TOKEN}. Choose another slug`;
    const skuTaken = (sku: string) =>
        `The SKU "${sku}" is already used by another ProductVariant with the same owner`;
    const raw = (id: string) => id.replace(/^T_/, '');
    const rawConnection = () => server.app.get(TransactionalConnection).rawConnection;

    // There is no API to create a Seller-owned Product yet
    async function makeSellerOwned(productId: string) {
        await rawConnection()
            .getRepository(Product)
            .update(raw(productId), { ownerStoreId: null, ownerSellerId: 1 });
    }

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

    async function duplicateSkus(productId: string) {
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
            channelIds[token] = (createChannel as any).id;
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
                slugTaken('store-lamp'),
            );
        });

        it('creating a global product with the slug of a Store product names the Store', async () => {
            await newProduct(ALL_TOKEN, 'store-desk');
            await expect(newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'store-desk')).rejects.toThrow(
                slugTaken('store-desk'),
            );
        });

        it('only the requested slug is rejected, a taken suffix is skipped', async () => {
            await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'suffixed');
            await newProduct(ALL_TOKEN, 'suffixed-2');
            expect((await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'suffixed')).slug).toBe('suffixed-3');
        });

        it('a global product cannot take the slug of a Seller product in a Store', async () => {
            const owned = await newProduct(ALL_TOKEN, 'seller-bench');
            await makeSellerOwned(owned.id);
            await expect(newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'seller-bench')).rejects.toThrow(
                slugTaken('seller-bench'),
            );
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

        it('renaming into the slug of a global product listed by a row in a SELECTED Store', async () => {
            const global = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'rowed-stool');
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignProducts, {
                input: { channelId: channelIds[SELECTED_TOKEN], productIds: [global.id] },
            });
            const own = await newProduct(SELECTED_TOKEN, 'own-stool');
            const { updateProduct: renamed } = await rename(SELECTED_TOKEN, own.id, 'rowed-stool');
            expect(renamed.slug).toBe('rowed-stool-2');
        });

        it('a Store context finds the Store product by slug', async () => {
            await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'two-owners');
            const own = await newProduct(SELECTED_TOKEN, 'two-owners');
            expect(own.slug).toBe('two-owners');
            adminClient.setChannelToken(SELECTED_TOKEN);
            const { product } = await adminClient.query(productBySlug, { slug: 'two-owners' });
            expect(product?.id).toBe(own.id);
        });

        it('without an ALL Store, a global product ignores the slugs of Stores', async () => {
            const setAll = (globalCatalog: StoreGlobalCatalogInput) => {
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                return adminClient.query(updateChannel, {
                    input: { id: channelIds[ALL_TOKEN], globalCatalog },
                });
            };
            await newProduct(SELECTED_TOKEN, 'no-all-chest');
            await setAll(StoreGlobalCatalogInput.SELECTED);
            try {
                // The default Store of a new install is ALL, which does not count
                expect((await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'no-all-chest')).slug).toBe(
                    'no-all-chest',
                );
                expect((await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'no-all-chest')).slug).toBe(
                    'no-all-chest-2',
                );
            } finally {
                await setAll(StoreGlobalCatalogInput.ALL);
            }
        });

        it('a Collection created in a global context under a Store Collection is the Store’s', async () => {
            await newCollection(E2E_DEFAULT_CHANNEL_TOKEN, 'global-shelf');
            const parent = await newCollection(ALL_TOKEN, 'store-parent');
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { createCollection: child } = await adminClient.query(createCollection, {
                input: { parentId: parent.id, filters: [], translations: translations('global-shelf') },
            });
            // Suffixed rather than rejected: the child is not global
            expect(child.slug).toBe('global-shelf-2');
        });

        it('duplicating never rejects the generated slug of the copy', async () => {
            const global = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'copied-chair');
            const copySlug = async (token: string) => {
                adminClient.setChannelToken(token);
                const { duplicateEntity: result } = await adminClient.query(duplicateEntity, {
                    input: {
                        entityName: 'Product',
                        entityId: global.id,
                        duplicatorInput: {
                            code: 'product-duplicator',
                            arguments: [{ name: 'includeVariants', value: 'false' }],
                        },
                    },
                });
                const { product } = await adminClient.query(productSlug, {
                    id: (result as { newEntityId: string }).newEntityId,
                });
                return product?.slug;
            };
            expect(await copySlug(ALL_TOKEN)).toBe('copied-chair-copy');
            // The Store's copy holds the slug which the global copy would get
            expect(await copySlug(E2E_DEFAULT_CHANNEL_TOKEN)).toBe('copied-chair-copy-2');
        });

        it('collections follow the same rules', async () => {
            await newCollection(E2E_DEFAULT_CHANNEL_TOKEN, 'global-sale');
            expect((await newCollection(ALL_TOKEN, 'global-sale')).slug).toBe('global-sale-2');
            await newCollection(ALL_TOKEN, 'store-sale');
            await expect(newCollection(E2E_DEFAULT_CHANNEL_TOKEN, 'store-sale')).rejects.toThrow(
                slugTaken('store-sale'),
            );
        });
    });

    describe('SKUs', () => {
        // Each test makes its own Products and uses its own SKUs
        let n = 0;
        const productIn = async (token: string) => (await newProduct(token, `sku-product-${++n}`)).id;

        it('two Stores, and global data, can use the same SKU', async () => {
            for (const token of [ALL_TOKEN, SELECTED_TOKEN, E2E_DEFAULT_CHANNEL_TOKEN]) {
                expect((await newVariant(token, await productIn(token), 'SHARED')).sku).toBe('SHARED');
            }
        });

        it('a SKU is unique within a Store and within global data', async () => {
            for (const token of [ALL_TOKEN, E2E_DEFAULT_CHANNEL_TOKEN]) {
                const sku = `UNIQUE-${token}`;
                await newVariant(token, await productIn(token), sku);
                const other = await productIn(token);
                await expect(newVariant(token, other, sku)).rejects.toThrow(skuTaken(sku));
            }
        });

        it('checks a changed SKU, and a deleted variant frees its SKU', async () => {
            await newVariant(ALL_TOKEN, await productIn(ALL_TOKEN), 'OTHER');
            const variant = await newVariant(ALL_TOKEN, await productIn(ALL_TOKEN), 'MINE');
            const update = (sku: string) =>
                adminClient.query(updateVariants, { input: [{ id: variant.id, sku }] });
            await expect(update('OTHER')).rejects.toThrow(skuTaken('OTHER'));
            await update('MINE');
            await update('RENAMED');
            await adminClient.query(deleteVariant, { id: variant.id });
            const next = await productIn(ALL_TOKEN);
            expect((await newVariant(ALL_TOKEN, next, 'RENAMED')).sku).toBe('RENAMED');
        });

        it('a duplicate SKU from before v4 can be saved unchanged', async () => {
            await newVariant(ALL_TOKEN, await productIn(ALL_TOKEN), 'LEGACY');
            const variant = await newVariant(ALL_TOKEN, await productIn(ALL_TOKEN), 'LEGACY-TMP');
            // Written directly, as v3 allowed it
            await rawConnection().getRepository(ProductVariant).update(raw(variant.id), { sku: 'LEGACY' });
            const { updateProductVariants } = await adminClient.query(updateVariants, {
                input: [{ id: variant.id, sku: 'LEGACY', enabled: false }],
            });
            expect(updateProductVariants[0]?.sku).toBe('LEGACY');
        });

        it('rejects the same SKU twice in one bulk create, and creates neither', async () => {
            const productId = await productIn(SELECTED_TOKEN);
            adminClient.setChannelToken(SELECTED_TOKEN);
            const input = {
                productId,
                sku: 'BULK',
                translations: [{ languageCode: LanguageCode.en, name: 'bulk' }],
            };
            await expect(adminClient.query(createVariants, { input: [input, input] })).rejects.toThrow(
                skuTaken('BULK'),
            );
            const { product } = await adminClient.query(variantSkus, { id: productId });
            expect(product?.variants).toEqual([]);
        });

        it('each Seller has its own SKUs', async () => {
            await newVariant(E2E_DEFAULT_CHANNEL_TOKEN, await productIn(E2E_DEFAULT_CHANNEL_TOKEN), 'SELLER');
            const first = await productIn(ALL_TOKEN);
            const second = await productIn(ALL_TOKEN);
            await makeSellerOwned(first);
            await makeSellerOwned(second);
            // The same SKU as global data
            expect((await newVariant(E2E_DEFAULT_CHANNEL_TOKEN, first, 'SELLER')).sku).toBe('SELLER');
            await expect(newVariant(E2E_DEFAULT_CHANNEL_TOKEN, second, 'SELLER')).rejects.toThrow(
                skuTaken('SELLER'),
            );
        });

        it('numbers the copies of two variants which share a SKU', async () => {
            // Two of the four variants of the fixture product, as v3 allowed it
            await rawConnection().getRepository(ProductVariant).update([1, 2], { sku: 'TWIN' });
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const skus = await duplicateSkus('T_1');
            expect(skus?.filter(sku => sku.startsWith('TWIN')).sort()).toEqual(['TWIN-copy', 'TWIN-copy-2']);
        });

        it('duplicating a product twice numbers the copied SKUs', async () => {
            const productId = (await newProduct(ALL_TOKEN, 'sku-duplicate')).id;
            await newVariant(ALL_TOKEN, productId, 'DUP');
            expect(await duplicateSkus(productId)).toEqual(['DUP-copy']);
            expect(await duplicateSkus(productId)).toEqual(['DUP-copy-2']);
        });
    });
});
