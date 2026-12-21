/**
 * Per-Store listing of Products and ProductVariants (#3777).
 *
 * `Product.enabled` / `ProductVariant.enabled` stay global. `storeListingStatus` is how the active
 * Store lists the entity, `LISTED` by default, and set with `set…StoreListing`. They combine as a
 * master switch (see `ChannelEnabledChecker`): available in a Store = enabled globally AND listed
 * in that Store.
 *
 * The tests run in order and share the state they set up, like the other e2e specs.
 */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    SortOrder,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    mergeConfig,
    TransactionalConnection,
} from '@vendure/core';
import type { ErrorResultGuard } from '@vendure/testing';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { FragmentOf as ShopFragmentOf, graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createCollectionDocument,
    createProductDocument,
    updateProductDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    searchProductsShopDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import {
    listCollectionsInStores,
    listProductsInStores,
    listVariantsInStores,
} from './utils/store-catalog-listing';

const CHANNEL_B_TOKEN = 'channel_b_token';
const CHANNEL_C_TOKEN = 'channel_c_token';

const adminProductDocument = graphql(`
    query AdminProductStoreListingStatus($id: ID!) {
        product(id: $id) {
            id
            enabled
            storeListingStatus
            variants {
                id
                enabled
                storeListingStatus
            }
        }
    }
`);

const adminProductsDocument = graphql(`
    query AdminProductsStoreListingStatus($options: ProductListOptions) {
        products(options: $options) {
            totalItems
            items {
                id
                enabled
                storeListingStatus
            }
        }
    }
`);

const adminVariantsDocument = graphql(`
    query AdminVariantsStoreListingStatus($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            totalItems
            items {
                id
                enabled
                storeListingStatus
            }
        }
    }
`);

const adminCollectionVariantsDocument = graphql(`
    query AdminCollectionVariantsStoreListingStatus($id: ID!, $options: ProductVariantListOptions) {
        collection(id: $id) {
            productVariants(options: $options) {
                items {
                    id
                }
            }
        }
    }
`);

const shopProductDocument = shopGraphql(`
    query ShopProductStoreListingStatus($id: ID!) {
        product(id: $id) {
            id
            enabled
            variants {
                id
            }
        }
    }
`);

const shopProductsDocument = shopGraphql(`
    query ShopProductsStoreListingStatus($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
            }
        }
    }
`);

const shopCollectionVariantsDocument = shopGraphql(`
    query ShopCollectionVariantsStoreListingStatus($id: ID!) {
        collection(id: $id) {
            productVariants {
                items {
                    id
                }
            }
        }
    }
`);

describe('Per-channel enabled for Products and ProductVariants (#3777)', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
        }),
    );

    const orderResultGuard: ErrorResultGuard<ShopFragmentOf<typeof updatedOrderFragment>> =
        createErrorResultGuard(input => !!input.lines);
    let channelCId: string;

    function asChannel(token: string) {
        adminClient.setChannelToken(token);
        shopClient.setChannelToken(token);
    }

    async function adminProduct(id: string) {
        const { product } = await adminClient.query(adminProductDocument, { id });
        if (!product) {
            throw new Error(`Product ${id} not found`);
        }
        return product;
    }

    async function shopProductIds() {
        const { products } = await shopClient.query(shopProductsDocument, { options: { take: 100 } });
        return products.items.map(p => p.id);
    }

    async function searchVariantIds(term: string) {
        await awaitRunningJobs(adminClient);
        const { search } = await shopClient.query(searchProductsShopDocument, {
            input: { term, groupByProduct: false },
        });
        return search.items.map(i => i.productVariantId).sort();
    }

    async function addItemToOrder(productVariantId: string) {
        const { addItemToOrder: result } = await shopClient.query(addItemToOrderDocument, {
            productVariantId,
            quantity: 1,
        });
        return result;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await awaitRunningJobs(adminClient, 10_000, 1000);

        for (const [code, token] of [
            ['channel-b', CHANNEL_B_TOKEN],
            ['channel-c', CHANNEL_C_TOKEN],
        ]) {
            const { storeId } = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            if (code === 'channel-c') {
                channelCId = storeId;
            }
        }
        // Product T_1 (Laptop, variants T_1..T_4) and T_2 (Curvy Monitor, T_5..T_6) go into channel B
        await listProductsInStores(adminClient, ['T_1', 'T_2'], ['T_2']);
        await awaitRunningJobs(adminClient);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('product', () => {
        it('is listed in every channel by default', async () => {
            for (const token of [E2E_DEFAULT_CHANNEL_TOKEN, CHANNEL_B_TOKEN]) {
                asChannel(token);
                const product = await adminProduct('T_1');
                expect(product.enabled).toBe(true);
                expect(product.storeListingStatus).toBe(StoreListingStatus.LISTED);
            }
        });

        it('is null in a context without a Store', async () => {
            adminClient.setSalesChannelToken(null);
            try {
                const product = await adminProduct('T_1');
                expect(product.storeListingStatus).toBeNull();
                expect(product.variants.map(v => v.storeListingStatus)).toEqual([null, null, null, null]);
            } finally {
                asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            }
        });

        it('pausing in channel B leaves the global value and the default channel alone', async () => {
            asChannel(CHANNEL_B_TOKEN);
            await listProductsInStores(adminClient, ['T_1'], ['T_2'], StoreListingStatus.PAUSED);
            const inB = await adminProduct('T_1');
            expect(inB.enabled).toBe(true);
            expect(inB.storeListingStatus).toBe(StoreListingStatus.PAUSED);

            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const inDefault = await adminProduct('T_1');
            expect(inDefault.enabled).toBe(true);
            expect(inDefault.storeListingStatus).toBe(StoreListingStatus.LISTED);
        });

        it('Admin products list filters on the active channel value', async () => {
            asChannel(CHANNEL_B_TOKEN);
            const { products: inB } = await adminClient.query(adminProductsDocument, {
                options: { filter: { storeListingStatus: { eq: StoreListingStatus.PAUSED } } },
            });
            expect(inB.items.map(p => p.id)).toEqual(['T_1']);
            expect(inB.items.map(p => p.storeListingStatus)).toEqual([StoreListingStatus.PAUSED]);
            const { products: listedInB } = await adminClient.query(adminProductsDocument, {
                options: { filter: { storeListingStatus: { eq: StoreListingStatus.LISTED } } },
            });
            expect(listedInB.items.map(p => p.id)).toEqual(['T_2']);

            // Each item resolves `storeListingStatus` from the row loaded by the list query
            const { products: allInB } = await adminClient.query(adminProductsDocument, {
                options: { sort: { id: SortOrder.ASC }, take: 2 },
            });
            expect(allInB.items.map(p => [p.id, p.storeListingStatus])).toEqual([
                ['T_1', StoreListingStatus.PAUSED],
                ['T_2', StoreListingStatus.LISTED],
            ]);

            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { products: inDefault } = await adminClient.query(adminProductsDocument, {
                options: { filter: { storeListingStatus: { eq: StoreListingStatus.PAUSED } } },
            });
            expect(inDefault.totalItems).toBe(0);
        });

        it('Shop API hides it in channel B only', async () => {
            asChannel(CHANNEL_B_TOKEN);
            const { product: inB } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(inB).toBeNull();
            expect(await shopProductIds()).toEqual(['T_2']);

            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product: inDefault } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(inDefault?.id).toBe('T_1');
            expect(await shopProductIds()).toContain('T_1');
        });

        it('cannot add its variant to a channel B order, can in the default channel', async () => {
            asChannel(CHANNEL_B_TOKEN);
            expect(await addItemToOrder('T_1')).toEqual(
                expect.objectContaining({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'UNAVAILABLE',
                }),
            );

            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const result = await addItemToOrder('T_1');
            orderResultGuard.assertSuccess(result);
            expect(result.lines.map(l => l.productVariant.id)).toEqual(['T_1']);
        });

        it('search is per channel', async () => {
            asChannel(CHANNEL_B_TOKEN);
            expect(await searchVariantIds('laptop')).toEqual([]);
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            expect(await searchVariantIds('laptop')).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
        });

        it('updateProduct leaves the Store listing unchanged', async () => {
            asChannel(CHANNEL_B_TOKEN);
            await adminClient.query(updateProductDocument, { input: { id: 'T_1' } });
            expect((await adminProduct('T_1')).storeListingStatus).toBe(StoreListingStatus.PAUSED);
        });

        it('listing it in channel B again makes it visible there', async () => {
            asChannel(CHANNEL_B_TOKEN);
            await listProductsInStores(adminClient, ['T_1'], ['T_2']);
            expect((await adminProduct('T_1')).storeListingStatus).toBe(StoreListingStatus.LISTED);
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
        });

        it('the global value is a master switch: disabled globally hides it in every channel', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(updateProductDocument, { input: { id: 'T_2', enabled: false } });
            expect(await shopProductIds()).not.toContain('T_2');
            asChannel(CHANNEL_B_TOKEN);
            // LISTED in B does not override the global switch
            expect((await adminProduct('T_2')).storeListingStatus).toBe(StoreListingStatus.LISTED);
            expect(await shopProductIds()).not.toContain('T_2');

            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(updateProductDocument, { input: { id: 'T_2', enabled: true } });
            asChannel(CHANNEL_B_TOKEN);
            expect(await shopProductIds()).toContain('T_2');
        });
    });

    describe('variant', () => {
        it('pausing a variant in the default channel leaves it available in channel B', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await listVariantsInStores(adminClient, ['T_2'], ['T_1'], StoreListingStatus.PAUSED);
            const inDefault = await adminProduct('T_1');
            expect(inDefault.variants.find(v => v.id === 'T_2')?.enabled).toBe(true);
            expect(inDefault.variants.find(v => v.id === 'T_2')?.storeListingStatus).toBe(
                StoreListingStatus.PAUSED,
            );

            asChannel(CHANNEL_B_TOKEN);
            const inB = await adminProduct('T_1');
            expect(inB.variants.find(v => v.id === 'T_2')?.storeListingStatus).toBe(
                StoreListingStatus.LISTED,
            );
        });

        it('Admin productVariants list filters on the active channel value', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { productVariants: inDefault } = await adminClient.query(adminVariantsDocument, {
                options: { filter: { storeListingStatus: { eq: StoreListingStatus.PAUSED } } },
            });
            expect(inDefault.items.map(v => v.id)).toEqual(['T_2']);

            asChannel(CHANNEL_B_TOKEN);
            const { productVariants: inB } = await adminClient.query(adminVariantsDocument, {
                options: { filter: { storeListingStatus: { eq: StoreListingStatus.PAUSED } } },
            });
            expect(inB.totalItems).toBe(0);
        });

        it('Shop API product.variants and search are filtered per channel', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product: inDefault } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(inDefault?.variants.map(v => v.id)).toEqual(['T_1', 'T_3', 'T_4']);
            expect(await searchVariantIds('laptop')).toEqual(['T_1', 'T_3', 'T_4']);

            asChannel(CHANNEL_B_TOKEN);
            const { product: inB } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(inB?.variants.map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
            expect(await searchVariantIds('laptop')).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
        });

        it('addItemToOrder respects the channel value of the variant', async () => {
            asChannel(CHANNEL_B_TOKEN);
            const result = await addItemToOrder('T_2');
            orderResultGuard.assertSuccess(result);
            expect(result.lines.map(l => l.productVariant.id)).toContain('T_2');
        });

        it('addItemToOrder rejects a variant paused in the active channel', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            expect(await addItemToOrder('T_2')).toEqual(
                expect.objectContaining({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'UNAVAILABLE',
                }),
            );
        });

        it('addItemToOrder rejects a variant which is not assigned to the active channel', async () => {
            // T_7 belongs to product T_3, which is only in the default channel
            asChannel(CHANNEL_B_TOKEN);
            expect(await addItemToOrder('T_7')).toEqual(
                expect.objectContaining({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'UNAVAILABLE',
                }),
            );
        });

        it('Shop API Collection.productVariants is filtered per channel; Admin API is not', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Laptops', slug: 'laptops', description: '' },
                    ],
                    filters: [
                        {
                            code: 'variant-id-filter',
                            arguments: [
                                { name: 'variantIds', value: '["T_1", "T_2", "T_3", "T_4"]' },
                                { name: 'combineWithAnd', value: 'true' },
                            ],
                        },
                    ],
                },
            });
            await listCollectionsInStores(adminClient, [createCollection.id], ['T_2']);
            await awaitRunningJobs(adminClient);
            const shopVariantIds = async () => {
                const { collection } = await shopClient.query(shopCollectionVariantsDocument, {
                    id: createCollection.id,
                });
                return collection?.productVariants.items.map(v => v.id).sort();
            };
            // T_2 is paused in the default channel only
            expect(await shopVariantIds()).toEqual(['T_1', 'T_3', 'T_4']);
            // In the Admin API, `enabled` filters on the global value
            const { collection: adminCollection } = await adminClient.query(adminCollectionVariantsDocument, {
                id: createCollection.id,
                options: { filter: { enabled: { eq: true } } },
            });
            expect(adminCollection?.productVariants.items.map(v => v.id).sort()).toEqual([
                'T_1',
                'T_2',
                'T_3',
                'T_4',
            ]);
            asChannel(CHANNEL_B_TOKEN);
            expect(await shopVariantIds()).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
        });
    });

    describe('creating and assigning', () => {
        it('createProduct lists the Product in the active channel', async () => {
            asChannel(CHANNEL_B_TOKEN);
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'B only', slug: 'b-only', description: '' },
                    ],
                },
            });
            const inB = await adminProduct(createProduct.id);
            expect(inB.enabled).toBe(true);
            expect(inB.storeListingStatus).toBe(StoreListingStatus.LISTED);

            // A Product of another Store is not in the default Store until it is listed there
            await listProductsInStores(adminClient, [createProduct.id], ['T_1'], StoreListingStatus.PAUSED);
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            expect((await adminProduct(createProduct.id)).storeListingStatus).toBe(StoreListingStatus.PAUSED);
        });

        it('listing a Product as PAUSED pauses it and its variants', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await listProductsInStores(adminClient, ['T_1'], [channelCId], StoreListingStatus.PAUSED);
            asChannel(CHANNEL_C_TOKEN);
            const product = await adminProduct('T_1');
            expect(product.storeListingStatus).toBe(StoreListingStatus.PAUSED);
            expect(product.variants.every(v => v.storeListingStatus === StoreListingStatus.PAUSED)).toBe(
                true,
            );
        });

        it('listing a variant as PAUSED pauses it', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await listVariantsInStores(adminClient, ['T_7'], [channelCId], StoreListingStatus.PAUSED);
            asChannel(CHANNEL_C_TOKEN);
            const { productVariants } = await adminClient.query(adminVariantsDocument, {
                options: { filter: { id: { eq: 'T_7' } } },
            });
            expect(productVariants.items[0]?.storeListingStatus).toBe(StoreListingStatus.PAUSED);
        });
    });

    describe('schema synchronization', () => {
        it('keeps the per-channel values', async () => {
            const dataSource = server.app.get(TransactionalConnection).rawConnection;
            const repo = dataSource.getRepository('Listing');
            const disabled = () =>
                repo.find({
                    where: { status: 'PAUSED' },
                    order: { productVariantId: 'ASC', storeId: 'ASC' },
                });
            const disabledBefore = await disabled();
            expect(disabledBefore.length).toBeGreaterThan(0);

            await dataSource.synchronize();
            await dataSource.synchronize();

            expect(await disabled()).toEqual(disabledBefore);
        });
    });
});
