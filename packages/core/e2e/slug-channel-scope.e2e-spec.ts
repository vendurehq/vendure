import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';

// OSS-1000 / #2843 — slugs are unique per Store, not globally.
describe('Slug uniqueness is scoped per Store', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const B_TOKEN = 'slug-b-token';
    const C_TOKEN = 'slug-c-token';
    let bStoreId: string;

    const createProduct = graphql(`
        mutation SlugCreateProduct($input: CreateProductInput!) {
            createProduct(input: $input) {
                id
                slug
            }
        }
    `);
    const updateProduct = graphql(`
        mutation SlugUpdateProduct($input: UpdateProductInput!) {
            updateProduct(input: $input) {
                id
                slug
            }
        }
    `);
    const productBySlug = graphql(`
        query SlugProductBySlug($slug: String!) {
            product(slug: $slug) {
                id
                slug
                name
            }
        }
    `);
    const productById = graphql(`
        query SlugProductById($id: ID!) {
            product(id: $id) {
                id
            }
        }
    `);
    const variantById = graphql(`
        query SlugVariantById($id: ID!) {
            productVariant(id: $id) {
                id
            }
        }
    `);
    const collectionById = graphql(`
        query SlugCollectionById($id: ID!) {
            collection(id: $id) {
                id
            }
        }
    `);
    const listProducts = graphql(`
        mutation SlugListProducts($input: SetProductsStoreListingInput!) {
            setProductsStoreListing(input: $input) {
                productId
            }
        }
    `);
    const createVariants = graphql(`
        mutation SlugCreateVariants($input: [CreateProductVariantInput!]!) {
            createProductVariants(input: $input) {
                id
            }
        }
    `);
    const listVariants = graphql(`
        mutation SlugListVariants($input: SetProductVariantsStoreListingInput!) {
            setProductVariantsStoreListing(input: $input) {
                productVariantId
            }
        }
    `);
    const slugForEntity = graphql(`
        query SlugSlugForEntity($input: SlugForEntityInput!) {
            slugForEntity(input: $input)
        }
    `);
    const createCollection = graphql(`
        mutation SlugCreateCollection($input: CreateCollectionInput!) {
            createCollection(input: $input) {
                id
                slug
            }
        }
    `);
    const listCollections = graphql(`
        mutation SlugListCollections($input: SetCollectionsStoreListingInput!) {
            setCollectionsStoreListing(input: $input) {
                id
            }
        }
    `);
    const collectionBySlug = graphql(`
        query SlugCollectionBySlug($slug: String!) {
            collection(slug: $slug) {
                id
                slug
                name
            }
        }
    `);
    const shopProductBySlug = shopGraphql(`
        query SlugShopProductBySlug($slug: String!) {
            product(slug: $slug) {
                id
                name
            }
        }
    `);

    async function newProduct(token: string, name: string, slug: string) {
        adminClient.setSalesChannelToken(token);
        const { createProduct: p } = await adminClient.query(createProduct, {
            input: {
                translations: [{ languageCode: LanguageCode.en, name, slug, description: '' }],
            },
        });
        return p;
    }

    async function newCollection(token: string, name: string, slug: string) {
        adminClient.setSalesChannelToken(token);
        const { createCollection: c } = await adminClient.query(createCollection, {
            input: {
                filters: [],
                translations: [{ languageCode: LanguageCode.en, name, slug, description: '' }],
            },
        });
        return c;
    }

    async function productInStore(token: string, id: string) {
        adminClient.setSalesChannelToken(token);
        const { product } = await adminClient.query(productById, { id });
        return product;
    }

    async function lookup(token: string, slug: string) {
        adminClient.setSalesChannelToken(token);
        const { product } = await adminClient.query(productBySlug, { slug });
        return product;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const [code, token] of [
            ['slug-b', B_TOKEN],
            ['slug-c', C_TOKEN],
        ]) {
            const createdStore = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            if (code === 'slug-b') {
                bStoreId = createdStore.storeId;
            }
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // #2843 — the reported flow: a product in another Store takes the slug of one in the default
    // Store, and is then found by it there. Global products are unique among themselves, so the
    // second product is the other Store's own.
    it('a product of another Store can take the slug of a global product and be found by it', async () => {
        const original = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'Copy Me', 'copy-me');
        const copy = await newProduct(B_TOKEN, 'Copy Me B', 'copy-me');
        expect(copy.slug).toBe('copy-me');

        expect((await lookup(B_TOKEN, 'copy-me'))?.id).toBe(copy.id);
        shopClient.setSalesChannelToken(B_TOKEN);
        const { product: shopResult } = await shopClient.query(shopProductBySlug, { slug: 'copy-me' });
        expect(shopResult?.id).toBe(copy.id);
        // In the default Store the global product owns the slug.
        expect((await lookup(E2E_DEFAULT_CHANNEL_TOKEN, 'copy-me'))?.id).toBe(original.id);
    });

    it('the same slug can be used in two non-default Stores', async () => {
        const inB = await newProduct(B_TOKEN, 'Shared B', 'shared');
        const inC = await newProduct(C_TOKEN, 'Shared C', 'shared');
        expect(inB.slug).toBe('shared');
        expect(inC.slug).toBe('shared');
        expect((await lookup(B_TOKEN, 'shared'))?.id).toBe(inB.id);
        expect((await lookup(C_TOKEN, 'shared'))?.id).toBe(inC.id);
    });

    it('listing a product in a Store where its slug is taken is rejected', async () => {
        await newProduct(B_TOKEN, 'Clash B', 'clash');
        const inC = await newProduct(C_TOKEN, 'Clash C', 'clash');
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await expect(
            adminClient.query(listProducts, {
                input: { storeIds: [bStoreId], productIds: [inC.id], status: StoreListingStatus.LISTED },
            }),
        ).rejects.toThrow(/clash/);
        expect(await productInStore(B_TOKEN, inC.id)).toBeNull();
    });

    it("listing a variant in a Store where its product's slug is taken is rejected", async () => {
        await newProduct(B_TOKEN, 'Variant Clash B', 'variant-clash');
        const inC = await newProduct(C_TOKEN, 'Variant Clash C', 'variant-clash');
        adminClient.setSalesChannelToken(C_TOKEN);
        const { createProductVariants } = await adminClient.query(createVariants, {
            input: [
                {
                    productId: inC.id,
                    sku: 'VARIANT-CLASH-C',
                    price: 100,
                    translations: [{ languageCode: LanguageCode.en, name: 'Variant Clash C' }],
                },
            ],
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await expect(
            adminClient.query(listVariants, {
                input: {
                    storeIds: [bStoreId],
                    productVariantIds: [createProductVariants[0]?.id as string],
                    status: StoreListingStatus.LISTED,
                },
            }),
        ).rejects.toThrow(/variant-clash/);
        expect(await productInStore(B_TOKEN, inC.id)).toBeNull();
        adminClient.setSalesChannelToken(B_TOKEN);
        const { productVariant } = await adminClient.query(variantById, {
            id: createProductVariants[0]?.id as string,
        });
        expect(productVariant).toBeNull();
    });

    it('updating a slug checks every non-default Store the product belongs to', async () => {
        await newProduct(B_TOKEN, 'Taken in B', 'taken-in-b');
        const both = await newProduct(C_TOKEN, 'In B and C', 'in-b-and-c');
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(listProducts, {
            input: { storeIds: [bStoreId], productIds: [both.id], status: StoreListingStatus.LISTED },
        });

        adminClient.setSalesChannelToken(C_TOKEN);
        const { updateProduct: updated } = await adminClient.query(updateProduct, {
            input: { id: both.id, translations: [{ languageCode: LanguageCode.en, slug: 'taken-in-b' }] },
        });
        expect(updated.slug).toBe('taken-in-b-2');
    });

    it('a global product may take the slug of a Store which does not list it', async () => {
        const inB = await newProduct(B_TOKEN, 'Dflt B', 'dflt');
        const global = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'Dflt Default', 'dflt');
        expect(global.slug).toBe('dflt');
        expect((await lookup(B_TOKEN, 'dflt'))?.id).toBe(inB.id);
        expect((await lookup(E2E_DEFAULT_CHANNEL_TOKEN, 'dflt'))?.id).toBe(global.id);
    });

    it('a default-Store lookup prefers the global product', async () => {
        // The B product is older, so this checks the preference rather than the age order.
        const inB = await newProduct(B_TOKEN, 'Pref B', 'pref-b');
        const onlyDefault = await newProduct(E2E_DEFAULT_CHANNEL_TOKEN, 'Pref Default', 'pref');
        adminClient.setSalesChannelToken(B_TOKEN);
        const { updateProduct: renamed } = await adminClient.query(updateProduct, {
            input: { id: inB.id, translations: [{ languageCode: LanguageCode.en, slug: 'pref' }] },
        });
        expect(renamed.slug).toBe('pref');

        expect((await lookup(E2E_DEFAULT_CHANNEL_TOKEN, 'pref'))?.id).toBe(onlyDefault.id);
        expect((await lookup(B_TOKEN, 'pref'))?.id).toBe(inB.id);
    });

    it('saving an unchanged slug never renames it', async () => {
        // The global "pref" shares its slug with the B product from the previous test.
        const onlyDefault = await lookup(E2E_DEFAULT_CHANNEL_TOKEN, 'pref');
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { updateProduct: updated } = await adminClient.query(updateProduct, {
            input: {
                id: onlyDefault?.id as string,
                translations: [{ languageCode: LanguageCode.en, name: 'Pref Default renamed', slug: 'pref' }],
            },
        });
        expect(updated.slug).toBe('pref');
    });

    it('two non-default products with the same slug resolve to the oldest in the default Store', async () => {
        const first = await newProduct(B_TOKEN, 'Tie B', 'tie');
        await newProduct(C_TOKEN, 'Tie C', 'tie');
        expect((await lookup(E2E_DEFAULT_CHANNEL_TOKEN, 'tie'))?.id).toBe(first.id);
    });

    // slugForEntity backs the dashboard slug input, so its suggestion must match validation.
    it('slugForEntity only considers the active Store', async () => {
        await newProduct(C_TOKEN, 'Only In C', 'only-in-c');
        adminClient.setSalesChannelToken(B_TOKEN);
        const { slugForEntity: suggestion } = await adminClient.query(slugForEntity, {
            input: { entityName: 'Product', fieldName: 'slug', inputValue: 'Only In C' },
        });
        expect(suggestion).toBe('only-in-c');

        adminClient.setSalesChannelToken(C_TOKEN);
        const { slugForEntity: inC } = await adminClient.query(slugForEntity, {
            input: { entityName: 'Product', fieldName: 'slug', inputValue: 'Only In C' },
        });
        expect(inC).toBe('only-in-c-1');
    });

    describe('collections', () => {
        it('the same collection slug can be used in two Stores', async () => {
            const inB = await newCollection(B_TOKEN, 'Summer B', 'summer');
            const inC = await newCollection(C_TOKEN, 'Summer C', 'summer');
            expect(inB.slug).toBe('summer');
            expect(inC.slug).toBe('summer');
            adminClient.setSalesChannelToken(B_TOKEN);
            expect((await adminClient.query(collectionBySlug, { slug: 'summer' })).collection?.id).toBe(
                inB.id,
            );
        });

        it('listing a collection in a Store where its slug is taken is rejected', async () => {
            adminClient.setSalesChannelToken(C_TOKEN);
            const cSummer = (await adminClient.query(collectionBySlug, { slug: 'summer' })).collection;
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await expect(
                adminClient.query(listCollections, {
                    input: { storeIds: [bStoreId], collectionIds: [cSummer?.id as string], listed: true },
                }),
            ).rejects.toThrow(/summer/);
            adminClient.setSalesChannelToken(B_TOKEN);
            const { collection } = await adminClient.query(collectionById, { id: cSummer?.id as string });
            expect(collection).toBeNull();
        });

        it('a default-Store collection lookup resolves to the oldest collection', async () => {
            adminClient.setSalesChannelToken(B_TOKEN);
            const bSummer = (await adminClient.query(collectionBySlug, { slug: 'summer' })).collection;
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const fromDefault = (await adminClient.query(collectionBySlug, { slug: 'summer' })).collection;
            expect(fromDefault?.id).toBe(bSummer?.id);
        });
    });
});
