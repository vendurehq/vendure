import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    StoreGlobalCatalog as StoreGlobalCatalogInput,
} from '@vendure/common/lib/generated-types';
import {
    ChannelAssignmentService,
    ChannelService,
    Collection,
    CollectionModificationEvent,
    CollectionService,
    CollectionStore,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    EventBus,
    Listing,
    mergeConfig,
    Product,
    ProductStore,
    ProductStoreEvent,
    ProductVariant,
    RequestContext,
    RequestContextService,
    Store,
    StoreGlobalCatalog,
    StoreGlobalCatalogEvent,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { reindexDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    assignCollectionsToChannelDocument,
    assignProductToChannelDocument,
    assignProductVariantToChannelDocument,
    createCollectionDocument,
    createProductDocument,
    createProductVariantsDocument,
    removeProductFromChannelDocument,
    removeProductVariantFromChannelDocument,
    updateChannelDocument,
    updateCollectionDocument,
    updateProductDocument,
} from './graphql/shared-definitions';
import { searchProductsShopDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';

const adminProductDocument = graphql(`
    query GlobalCatalogAdminProduct($id: ID!) {
        product(id: $id) {
            id
            enabledInChannel
            channels {
                id
            }
            variants {
                id
            }
        }
    }
`);

const adminProductsDocument = graphql(`
    query GlobalCatalogAdminProducts {
        products(options: { take: 100 }) {
            items {
                id
                enabledInChannel
            }
        }
    }
`);

const adminCollectionDocument = graphql(`
    query GlobalCatalogAdminCollection($id: ID!) {
        collection(id: $id) {
            id
        }
    }
`);

const channelsGlobalCatalogDocument = graphql(`
    query GlobalCatalogChannels {
        channels(options: { sort: { id: ASC } }) {
            items {
                code
                globalCatalog
            }
        }
    }
`);

const setGlobalCatalogDocument = graphql(`
    mutation GlobalCatalogSetGlobalCatalog($id: ID!, $globalCatalog: StoreGlobalCatalog!) {
        updateChannel(input: { id: $id, globalCatalog: $globalCatalog }) {
            ... on Channel {
                id
            }
        }
    }
`);

const removeCollectionsFromChannelDocument = graphql(`
    mutation GlobalCatalogRemoveCollections($input: RemoveCollectionsFromChannelInput!) {
        removeCollectionsFromChannel(input: $input) {
            id
        }
    }
`);

const shopProductDocument = shopGraphql(`
    query GlobalCatalogShopProduct($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
            }
        }
    }
`);

const shopProductsDocument = shopGraphql(`
    query GlobalCatalogShopProducts {
        products(options: { take: 100 }) {
            items {
                id
            }
        }
    }
`);

const shopCollectionDocument = shopGraphql(`
    query GlobalCatalogShopCollection($id: ID!) {
        collection(id: $id) {
            id
        }
    }
`);

const shopCollectionsDocument = shopGraphql(`
    query GlobalCatalogShopCollections {
        collections(options: { take: 100 }) {
            items {
                id
            }
        }
    }
`);

const shopProductCollectionsDocument = shopGraphql(`
    query GlobalCatalogShopProductCollections($id: ID!) {
        product(id: $id) {
            id
            collections {
                id
            }
        }
    }
`);

const shopCollectionTreeDocument = shopGraphql(`
    query GlobalCatalogShopCollectionTree($id: ID!) {
        collection(id: $id) {
            id
            parent {
                id
            }
            children {
                id
            }
        }
    }
`);

const shopCollectionCountDocument = shopGraphql(`
    query GlobalCatalogShopCollectionCount($id: ID!) {
        collection(id: $id) {
            id
            productVariantCount
            productVariants {
                totalItems
            }
        }
    }
`);

const adminCollectionTreeDocument = graphql(`
    query GlobalCatalogAdminCollectionTree($id: ID!) {
        collection(id: $id) {
            id
            children {
                id
            }
        }
    }
`);

const deleteCollectionDocument = graphql(`
    mutation GlobalCatalogDeleteCollection($id: ID!) {
        deleteCollection(id: $id) {
            result
        }
    }
`);

const indexJobsDocument = gql`
    query GlobalCatalogIndexJobs {
        jobs(
            options: {
                filter: { queueName: { eq: "update-search-index" } }
                sort: { createdAt: DESC }
                take: 100
            }
        ) {
            items {
                id
                state
                error
                data
            }
        }
    }
`;

const updateStoreNoteDocument = gql`
    mutation GlobalCatalogUpdateStoreNote($id: ID!, $storeNote: String) {
        updateProduct(input: { id: $id, customFields: { storeNote: $storeNote } }) {
            id
        }
    }
`;

const storeNoteDocument = gql`
    query GlobalCatalogStoreNote($id: ID!) {
        product(id: $id) {
            id
            customFields {
                storeNote
            }
        }
    }
`;

// A Store with globalCatalog ALL lists every global Product and Collection, also without a row.
// A row with enabled false takes it off sale. A Store with SELECTED lists only those with a row.
describe('Store globalCatalog', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: false }), DefaultJobQueuePlugin],
            customFields: {
                Product: [{ name: 'storeNote', type: 'string', scope: 'store', nullable: true }],
            },
        }),
    );
    const productEvents: ProductStoreEvent[] = [];
    let selectedChannelId: string;
    let allChannelId: string;
    let collectionId: string;

    const numericId = (id: string) => Number(id.replace('T_', ''));

    function asChannel(token: string) {
        adminClient.setChannelToken(token);
        shopClient.setChannelToken(token);
    }

    function repository<T extends object>(entity: new (...args: any[]) => T) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function createChannel(code: string) {
        const { storeId } = await createStore(adminClient, {
            code,
            token: code,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        return storeId;
    }

    async function deleteDefaultStoreRow(productId: number) {
        await repository(ProductStore).delete({ productId, storeId: 1 });
    }

    async function productRow(productId: number, channelId: string) {
        return repository(ProductStore).findOneBy({ productId, storeId: numericId(channelId) });
    }

    async function shopProductIds() {
        const { products } = await shopClient.query(shopProductsDocument);
        return products.items.map(p => p.id);
    }

    async function searchProductIds(term: string) {
        await awaitRunningJobs(adminClient, 30_000);
        const { search } = await shopClient.query(searchProductsShopDocument, {
            input: { term, groupByProduct: true },
        });
        return search.items.map(i => i.productId);
    }

    // The events are published after the mutation's transaction commits.
    async function eventsReceived(count: number) {
        const deadline = Date.now() + 5000;
        while (productEvents.length < count && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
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
        server.app
            .get(EventBus)
            .ofType(ProductStoreEvent)
            .subscribe(event => productEvents.push(event));
        selectedChannelId = await createChannel('selected-store');
        allChannelId = await createChannel('all-store');
        await adminClient.query(setGlobalCatalogDocument, {
            id: allChannelId,
            globalCatalog: StoreGlobalCatalogInput.ALL,
        });
        const { createCollection } = await adminClient.query(createCollectionDocument, {
            input: {
                filters: [],
                translations: [
                    { languageCode: LanguageCode.en, name: 'Shared', slug: 'shared', description: '' },
                ],
            },
        });
        collectionId = createCollection.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        productEvents.length = 0;
    });

    it('the first Store of a new install is ALL, and a new Store is SELECTED', async () => {
        const stores = await repository(Store).find({ order: { id: 'ASC' } });
        expect(stores.map(s => [s.code, s.globalCatalog])).toEqual([
            ['__default_channel__', StoreGlobalCatalog.ALL],
            ['selected-store', StoreGlobalCatalog.SELECTED],
            ['all-store', StoreGlobalCatalog.ALL],
        ]);
        // The Admin API shows the value of each Channel's Store
        const { channels } = await adminClient.query(channelsGlobalCatalogDocument);
        expect(channels.items.map(c => [c.code, c.globalCatalog])).toEqual(
            stores.map(s => [s.code, s.globalCatalog]),
        );
    });

    describe('a global Product without a row', () => {
        beforeAll(async () => {
            await repository(ProductStore).delete({ productId: 1, storeId: 1 });
        });

        it('is found and listed by the Admin API of an ALL Store, enabled', async () => {
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_1' });
            expect(product?.enabledInChannel).toBe(true);
            // The default Channel sees every Channel of a Product: here the two ALL Stores
            expect(product?.channels.map(c => c.id).sort()).toEqual(['T_1', allChannelId].sort());
            const { products } = await adminClient.query(adminProductsDocument);
            expect(products.items.find(p => p.id === 'T_1')?.enabledInChannel).toBe(true);
        });

        it('is on sale in the Shop API and in search', async () => {
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
            // Rebuilt from the Store's rows, which no longer include the Product
            await adminClient.query(reindexDocument);
            expect(await shopProductIds()).toContain('T_1');
            expect(await searchProductIds('laptop')).toContain('T_1');
        });

        // Its variants are listed there too, without Listings, and sold at their global prices
        // until the Store sets its own. So the shop can buy them and find them in search.
        it('is listed in another ALL Store, which it was never assigned to, with variants at their global prices', async () => {
            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
            expect(product?.variants.map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
            const { product: adminProduct } = await adminClient.query(adminProductDocument, { id: 'T_1' });
            expect(adminProduct?.id).toBe('T_1');
            expect(adminProduct?.variants.map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
            expect(await searchProductIds('laptop')).toContain('T_1');
        });

        it('is not in a SELECTED Store', async () => {
            asChannel('selected-store');
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_1' });
            expect(product).toBeNull();
            expect(await shopProductIds()).not.toContain('T_1');
        });
    });

    describe('writes for a global Product without a row', () => {
        it('a disabled Product is not on sale', async () => {
            await deleteDefaultStoreRow(4);
            await adminClient.query(updateProductDocument, { input: { id: 'T_4', enabled: false } });

            const { product } = await shopClient.query(shopProductDocument, { id: 'T_4' });
            expect(product).toBeNull();
            expect(await shopProductIds()).not.toContain('T_4');
        });

        it('updateProduct with enabledInChannel false writes a row which takes it off sale', async () => {
            await deleteDefaultStoreRow(5);
            await adminClient.query(updateProductDocument, { input: { id: 'T_5', enabledInChannel: false } });

            expect((await productRow(5, 'T_1'))?.enabled).toBe(false);
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_5' });
            expect(product?.enabledInChannel).toBe(false);
            // The list loads the row with the Products
            const { products } = await adminClient.query(adminProductsDocument);
            expect(products.items.find(p => p.id === 'T_5')?.enabledInChannel).toBe(false);
            const { product: shopProduct } = await shopClient.query(shopProductDocument, { id: 'T_5' });
            expect(shopProduct).toBeNull();
        });

        it('a Store-scoped custom field is written to a new row', async () => {
            await deleteDefaultStoreRow(6);
            await adminClient.query(updateStoreNoteDocument, { id: 'T_6', storeNote: 'only here' });

            const row = await productRow(6, 'T_1');
            expect(row?.enabled).toBe(true);
            const { product } = await adminClient.query(storeNoteDocument, { id: 'T_6' });
            expect(product.customFields.storeNote).toBe('only here');
        });
    });

    // The default Store refuses removals, so these run in the other ALL Store.
    describe('removing a global Product from an ALL Store', () => {
        beforeAll(async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: allChannelId, productIds: ['T_2'], priceFactor: 1 },
            });
        });

        it('writes a row with enabled false, which takes it off sale', async () => {
            asChannel('all-store');
            expect(await searchProductIds('curvy')).toContain('T_2');
            productEvents.length = 0;

            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(removeProductFromChannelDocument, {
                input: { channelId: allChannelId, productIds: ['T_2'] },
            });
            await eventsReceived(1);

            const row = await repository(ProductStore).findOneBy({
                productId: 2,
                storeId: numericId(allChannelId),
            });
            expect(row?.enabled).toBe(false);
            expect(productEvents.map(e => e.listed)).toEqual([{ before: true, after: false }]);
        });

        it('keeps it in the Admin API of the Store, disabled', async () => {
            asChannel('all-store');
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_2' });
            expect(product?.enabledInChannel).toBe(false);
        });

        it('leaves it out of the Shop API and search', async () => {
            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_2' });
            expect(product).toBeNull();
            expect(await shopProductIds()).not.toContain('T_2');
            expect(await searchProductIds('curvy')).not.toContain('T_2');
        });

        it('assigning it again puts it on sale again', async () => {
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: allChannelId, productIds: ['T_2'], priceFactor: 1 },
            });
            await eventsReceived(1);
            expect(productEvents.map(e => e.listed)).toEqual([{ before: false, after: true }]);

            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_2' });
            expect(product?.id).toBe('T_2');
            expect(await searchProductIds('curvy')).toContain('T_2');
        });
    });

    describe('removing the last variant of a global Product from an ALL Store', () => {
        let variantIds: string[];

        beforeAll(async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: allChannelId, productIds: ['T_7'], priceFactor: 1 },
            });
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_7' });
            variantIds = product?.variants.map(v => v.id) ?? [];
            expect(variantIds.length).toBeGreaterThan(0);
        });

        it('leaves the Product listed, without variants to buy', async () => {
            await adminClient.query(removeProductVariantFromChannelDocument, {
                input: { channelId: allChannelId, productVariantIds: variantIds },
            });
            expect((await productRow(7, allChannelId))?.enabled).toBe(true);

            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_7' });
            expect(product?.id).toBe('T_7');
            expect(product?.variants).toEqual([]);
        });

        it('assigning the variants again makes it purchasable', async () => {
            await adminClient.query(assignProductVariantToChannelDocument, {
                input: { channelId: allChannelId, productVariantIds: variantIds, priceFactor: 1 },
            });
            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_7' });
            expect(product?.variants.map(v => v.id).sort()).toEqual([...variantIds].sort());
        });
    });

    describe('a Product owned by a Store', () => {
        let ownedId: string;

        async function createOwnedProduct(slug: string) {
            asChannel('selected-store');
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [{ languageCode: LanguageCode.en, name: slug, slug, description: '' }],
                },
            });
            return createProduct.id;
        }

        it('is a member of its owner Store without a row', async () => {
            const id = await createOwnedProduct('owned-without-row');
            await repository(ProductStore).delete({
                productId: numericId(id),
                storeId: numericId(selectedChannelId),
            });

            asChannel('selected-store');
            const { product } = await adminClient.query(adminProductDocument, { id });
            expect(product?.enabledInChannel).toBe(true);
            const { product: shopProduct } = await shopClient.query(shopProductDocument, { id });
            expect(shopProduct?.id).toBe(id);
            asChannel('all-store');
            const { product: elsewhere } = await adminClient.query(adminProductDocument, { id });
            expect(elsewhere).toBeNull();
        });

        it('removing it from its owner Store writes a row with enabled false: the Product stays in the Store, off sale', async () => {
            ownedId = await createOwnedProduct('own-product');
            await adminClient.query(removeProductFromChannelDocument, {
                input: { channelId: selectedChannelId, productIds: [ownedId] },
            });

            expect((await productRow(numericId(ownedId), selectedChannelId))?.enabled).toBe(false);
            const { product } = await adminClient.query(adminProductDocument, { id: ownedId });
            expect(product?.enabledInChannel).toBe(false);
            const { product: shopProduct } = await shopClient.query(shopProductDocument, { id: ownedId });
            expect(shopProduct).toBeNull();
        });
    });

    describe('enabledInChannel in an ALL Store', () => {
        it('assigning a Product with enabledInChannel false takes it off sale', async () => {
            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: allChannelId,
                    productIds: ['T_3'],
                    priceFactor: 1,
                    enabledInChannel: false,
                },
            });
            const row = await repository(ProductStore).findOneBy({
                productId: 3,
                storeId: numericId(allChannelId),
            });
            expect(row?.enabled).toBe(false);

            asChannel('all-store');
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_3' });
            expect(product?.enabledInChannel).toBe(false);
            const { product: shopProduct } = await shopClient.query(shopProductDocument, { id: 'T_3' });
            expect(shopProduct).toBeNull();
        });

        it('assigning its variants leaves the Product off sale', async () => {
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_3' });
            await adminClient.query(assignProductVariantToChannelDocument, {
                input: {
                    channelId: allChannelId,
                    productVariantIds: product?.variants.map(v => v.id) ?? [],
                    priceFactor: 1,
                },
            });
            const row = await repository(ProductStore).findOneBy({
                productId: 3,
                storeId: numericId(allChannelId),
            });
            expect(row?.enabled).toBe(false);
            asChannel('all-store');
            const { product: shopProduct } = await shopClient.query(shopProductDocument, { id: 'T_3' });
            expect(shopProduct).toBeNull();
        });

        it('assigning the Product again without enabledInChannel puts it on sale', async () => {
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: allChannelId, productIds: ['T_3'], priceFactor: 1 },
            });
            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_3' });
            expect(product?.id).toBe('T_3');
        });
    });

    describe('a global Collection in an ALL Store', () => {
        it('is listed without a row', async () => {
            asChannel('all-store');
            const { collection } = await shopClient.query(shopCollectionDocument, { id: collectionId });
            expect(collection?.id).toBe(collectionId);
            const { collections } = await shopClient.query(shopCollectionsDocument);
            expect(collections.items.map(c => c.id)).toContain(collectionId);
        });

        it('removing it writes a row with enabled false, which hides it in the Shop API only', async () => {
            await adminClient.query(removeCollectionsFromChannelDocument, {
                input: { channelId: allChannelId, collectionIds: [collectionId] },
            });
            const row = await repository(CollectionStore).findOneBy({
                collectionId: numericId(collectionId),
                storeId: numericId(allChannelId),
            });
            expect(row?.enabled).toBe(false);

            asChannel('all-store');
            const { collection } = await shopClient.query(shopCollectionDocument, { id: collectionId });
            expect(collection).toBeNull();
            const { collections } = await shopClient.query(shopCollectionsDocument);
            expect(collections.items.map(c => c.id)).not.toContain(collectionId);
            const { collection: adminCollection } = await adminClient.query(adminCollectionDocument, {
                id: collectionId,
            });
            expect(adminCollection?.id).toBe(collectionId);
        });

        it('assigning it again lists it again', async () => {
            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: allChannelId, collectionIds: [collectionId] },
            });
            asChannel('all-store');
            const { collection } = await shopClient.query(shopCollectionDocument, { id: collectionId });
            expect(collection?.id).toBe(collectionId);
        });

        it('is not in a SELECTED Store', async () => {
            asChannel('selected-store');
            const { collection } = await shopClient.query(shopCollectionDocument, { id: collectionId });
            expect(collection).toBeNull();
        });
    });

    // v4 channels review #16: the Collection traversal fields and the variant counts read only what
    // the Store lists, not every Collection of the tree
    describe('Collection traversal and counts in a Store', () => {
        let childId: string;
        let selectedOwnedId: string;
        let variantIds: string[];

        beforeAll(async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_11' });
            variantIds = product?.variants.map(v => v.id) ?? [];
            const variantFilter = [
                {
                    code: 'variant-id-filter',
                    arguments: [
                        { name: 'variantIds', value: JSON.stringify(variantIds) },
                        { name: 'combineWithAnd', value: 'false' },
                    ],
                },
            ];
            const { createCollection: child } = await adminClient.query(createCollectionDocument, {
                input: {
                    parentId: collectionId,
                    filters: variantFilter,
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Shared child',
                            slug: 'shared-child',
                            description: '',
                        },
                    ],
                },
            });
            childId = child.id;
            // A Collection of the SELECTED Store, holding the same variants
            await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: selectedChannelId, productIds: ['T_11'] },
            });
            asChannel('selected-store');
            const { createCollection: owned } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: variantFilter,
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Selected own',
                            slug: 'selected-own',
                            description: '',
                        },
                    ],
                },
            });
            selectedOwnedId = owned.id;
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await awaitRunningJobs(adminClient, 30_000);
        });

        it('Product.collections leaves out a Collection of another Store', async () => {
            asChannel('all-store');
            const { product } = await shopClient.query(shopProductCollectionsDocument, { id: 'T_11' });
            const ids = product?.collections.map(c => c.id);
            expect(ids).toContain(childId);
            expect(ids).not.toContain(selectedOwnedId);

            asChannel('selected-store');
            const { product: selectedProduct } = await shopClient.query(shopProductCollectionsDocument, {
                id: 'T_11',
            });
            expect(selectedProduct?.collections.map(c => c.id)).toEqual([selectedOwnedId]);
        });

        it('productVariantCount counts only the variants which the Shop API shows', async () => {
            await adminClient.query(removeProductVariantFromChannelDocument, {
                input: { channelId: allChannelId, productVariantIds: [variantIds[0]] },
            });
            asChannel('all-store');
            const { collection } = await shopClient.query(shopCollectionCountDocument, { id: childId });
            expect(collection?.productVariants.totalItems).toBe(variantIds.length - 1);
            expect(collection?.productVariantCount).toBe(collection?.productVariants.totalItems);
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignProductVariantToChannelDocument, {
                input: { channelId: allChannelId, productVariantIds: [variantIds[0]] },
            });
        });

        it('Collection.children and parent leave out a Collection which the Store does not list', async () => {
            asChannel('all-store');
            const { collection: listed } = await shopClient.query(shopCollectionTreeDocument, {
                id: collectionId,
            });
            expect(listed?.children.map(c => c.id)).toContain(childId);

            await adminClient.query(removeCollectionsFromChannelDocument, {
                input: { channelId: allChannelId, collectionIds: [collectionId] },
            });
            const { collection: child } = await shopClient.query(shopCollectionTreeDocument, { id: childId });
            expect(child?.id).toBe(childId);
            expect(child?.parent).toBeNull();

            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: allChannelId, collectionIds: [collectionId] },
            });
            await adminClient.query(removeCollectionsFromChannelDocument, {
                input: { channelId: allChannelId, collectionIds: [childId] },
            });
            const { collection: parent } = await shopClient.query(shopCollectionTreeDocument, {
                id: collectionId,
            });
            expect(parent?.children.map(c => c.id)).not.toContain(childId);
            const { product } = await shopClient.query(shopProductCollectionsDocument, { id: 'T_11' });
            expect(product?.collections.map(c => c.id)).not.toContain(childId);
            // The Admin API of the Store still lists it, as a member of the Store
            const { collection: adminParent } = await adminClient.query(adminCollectionTreeDocument, {
                id: collectionId,
            });
            expect(adminParent?.children.map(c => c.id)).toContain(childId);

            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: allChannelId, collectionIds: [childId] },
            });
        });
    });

    // The membership rule is written as SQL (storeCatalogCondition) and in code (getStoreIdsOfMembers).
    describe('the SQL and the code membership rules', () => {
        const cases: Array<[string, () => Promise<{ productId: number; storeId: number }>, boolean]> = [
            [
                'a row',
                async () => {
                    await adminClient.query(assignProductToChannelDocument, {
                        input: { channelId: selectedChannelId, productIds: ['T_8'], priceFactor: 1 },
                    });
                    return { productId: 8, storeId: numericId(selectedChannelId) };
                },
                true,
            ],
            [
                'the owner Store, without a row',
                async () => {
                    asChannel('selected-store');
                    const { createProduct } = await adminClient.query(createProductDocument, {
                        input: {
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Parity',
                                    slug: 'parity',
                                    description: '',
                                },
                            ],
                        },
                    });
                    const productId = numericId(createProduct.id);
                    const storeId = numericId(selectedChannelId);
                    await repository(ProductStore).delete({ productId, storeId });
                    return { productId, storeId };
                },
                true,
            ],
            [
                'a global Product in an ALL Store, without a row',
                () => Promise.resolve({ productId: 1, storeId: 1 }),
                true,
            ],
            [
                'a global Product in a SELECTED Store, without a row',
                () => Promise.resolve({ productId: 1, storeId: numericId(selectedChannelId) }),
                false,
            ],
        ];

        async function membership(
            entityType: typeof Product | typeof ProductVariant,
            id: number,
            storeId: number,
        ) {
            const service = server.app.get(ChannelAssignmentService);
            const qb = repository<any>(entityType)
                .createQueryBuilder('entity')
                .where('entity.id = :id', { id });
            qb.andWhere(service.storeCatalogConditionOrThrow(qb, entityType, 'entity', storeId, 'member'));
            const bySql = (await qb.getCount()) === 1;
            const storeIds = await service.getStoreIdsOfMembers(RequestContext.empty(), entityType, [id]);
            const byCode = (storeIds.get(String(id)) ?? []).includes(String(storeId));
            return { bySql, byCode };
        }

        it.each(cases)('agree for %s', async (_, setUp, expected) => {
            const { productId, storeId } = await setUp();
            expect(await membership(Product, productId, storeId)).toEqual({
                bySql: expected,
                byCode: expected,
            });
        });

        // A ProductVariant follows the owner of its Product, and its row is its Listing
        const variantCases: Array<[string, () => Promise<{ variantId: number; storeId: number }>, boolean]> =
            [
                [
                    'a variant with a Listing',
                    async () => {
                        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
                        await adminClient.query(assignProductVariantToChannelDocument, {
                            input: {
                                channelId: selectedChannelId,
                                productVariantIds: ['T_9'],
                                priceFactor: 1,
                            },
                        });
                        return { variantId: 9, storeId: numericId(selectedChannelId) };
                    },
                    true,
                ],
                [
                    'a variant of a global Product in an ALL Store, without a Listing',
                    async () => {
                        await repository(Listing).delete({ productVariantId: 10, storeId: 1 });
                        return { variantId: 10, storeId: 1 };
                    },
                    true,
                ],
                [
                    'a variant of a global Product in a SELECTED Store, without a Listing',
                    () => Promise.resolve({ variantId: 10, storeId: numericId(selectedChannelId) }),
                    false,
                ],
            ];

        it.each(variantCases)('agree for %s', async (_, setUp, expected) => {
            const { variantId, storeId } = await setUp();
            expect(await membership(ProductVariant, variantId, storeId)).toEqual({
                bySql: expected,
                byCode: expected,
            });
        });
    });

    // The filters of a global Collection run once, in a global context, which has no Store when
    // there are several. The search index still gets the Collection in each Store which sells the
    // variants.
    describe("a global Collection's filters", () => {
        const productIdFilter = (...productIds: string[]) => ({
            code: 'product-id-filter',
            arguments: [{ name: 'productIds', value: JSON.stringify(productIds) }],
        });

        async function createCollection(token: string, slug: string, ...productIds: string[]) {
            asChannel(token);
            const { createCollection: collection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [productIdFilter(...productIds)],
                    translations: [{ languageCode: LanguageCode.en, name: slug, slug, description: '' }],
                },
            });
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            return collection.id;
        }

        /**
         * Applies the filters of the Collections in one job, reporting every variant, and
         * returns the search index jobs that it caused.
         */
        function indexJobsOfOneFiltersJob(collectionIds: string[]) {
            return indexJobsOf(async () => {
                const ctx = await server.app
                    .get(RequestContextService)
                    .create({ apiType: 'admin', isGlobal: true });
                await server.app.get(CollectionService).triggerApplyFiltersJob(ctx, {
                    collectionIds: collectionIds.map(numericId),
                    applyToChangedVariantsOnly: false,
                });
            });
        }

        /**
         * Publishes, in one tick, the CollectionModificationEvent of each Collection with the
         * variants of its Product, in the context of the given Channel (none for a global one), as
         * one filters job does for its Collections. The job publishes each Collection's event once
         * its filters have run, so how far apart they come depends on the database. On a slow
         * database they can fall into two windows and so two jobs, which is fine, as each job still
         * writes the right rows. Publishing them together makes the batch, which is what this tests,
         * independent of that. Returns the search index jobs they caused.
         */
        function indexJobsOfOneBatch(
            changes: Array<{ token?: string; collectionId: string; productId: string }>,
        ) {
            return indexJobsOf(async () => {
                const contexts = server.app.get(RequestContextService);
                const events = await Promise.all(
                    changes.map(async change => {
                        const ctx = await contexts.create(
                            change.token
                                ? { apiType: 'admin', channelOrToken: change.token }
                                : { apiType: 'admin', isGlobal: true },
                        );
                        const collection = await repository(Collection).findOneByOrFail({
                            id: numericId(change.collectionId),
                        });
                        const variants = await repository(ProductVariant).find({
                            where: { productId: numericId(change.productId) },
                        });
                        return new CollectionModificationEvent(
                            ctx,
                            collection,
                            variants.map(v => v.id),
                        );
                    }),
                );
                const eventBus = server.app.get(EventBus);
                await Promise.all(events.map(event => eventBus.publish(event)));
            });
        }

        /** Returns the search index jobs which the change caused. */
        async function indexJobsOf(change: () => Promise<unknown>) {
            await awaitRunningJobs(adminClient, 30_000);
            const before = new Set((await indexJobs()).map(job => job.id));
            await change();
            await awaitRunningJobs(adminClient, 30_000);
            return (await indexJobs())
                .filter(job => !before.has(job.id))
                .map(job => [job.type, job.state, job.error]);
        }

        async function indexJobs() {
            const { jobs } = await adminClient.query(indexJobsDocument);
            return (jobs.items as Array<{ id: string; state: string; error: unknown; data: any }>).map(
                job => ({
                    id: job.id,
                    type: job.data.type,
                    state: job.state,
                    error: job.error,
                }),
            );
        }

        async function searchCollectionProductIds(id: string) {
            return searchIndexedProductIds({ collectionId: id });
        }

        async function searchIndexedProductIds(
            input: { collectionId?: string; collectionSlug?: string },
            languageCode = LanguageCode.en,
        ) {
            await awaitRunningJobs(adminClient, 30_000);
            const { search } = await shopClient.query(
                searchProductsShopDocument,
                { input: { ...input, groupByProduct: true } },
                { languageCode },
            );
            return search.items.map(i => i.productId);
        }

        it('are indexed in every Store which sells the variants', async () => {
            const { createCollection: curvy } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [productIdFilter('T_2')],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Curvy',
                            slug: 'curvy-collection',
                            description: '',
                        },
                    ],
                },
            });

            expect(await searchCollectionProductIds(curvy.id)).toEqual(['T_2']);
            asChannel('all-store');
            expect(await searchCollectionProductIds(curvy.id)).toEqual(['T_2']);
            // Neither the Collection nor the Product is in the SELECTED Store
            asChannel('selected-store');
            expect(await searchCollectionProductIds(curvy.id)).toEqual([]);
        });

        // One filters job publishes the events of a Store's Collection in the Store's context and
        // those of a global Collection in a global context. The search plugin indexes the batch
        // with the first event's context, here the SELECTED Store's, which doesn't list the global
        // Collection's Product. The indexer still writes each variant's rows in its own Stores.
        // The events are published as the job does, but in one tick (see indexJobsOfOneBatch).
        it("indexes a Store's and a global Collection of one job in a batch", async () => {
            // Product T_8 is in the SELECTED Store (see the membership rules above)
            const storeCollectionId = await createCollection('selected-store', 'own-collection', 'T_8');
            const globalCollectionId = await createCollection(
                E2E_DEFAULT_CHANNEL_TOKEN,
                'global-collection',
                'T_2',
            );
            expect(numericId(storeCollectionId)).toBeLessThan(numericId(globalCollectionId));

            // The Store's Collection first
            expect(
                await indexJobsOfOneBatch([
                    { token: 'selected-store', collectionId: storeCollectionId, productId: 'T_8' },
                    { collectionId: globalCollectionId, productId: 'T_2' },
                ]),
            ).toEqual([['update-scope', 'COMPLETED', null]]);
            expect(await searchCollectionProductIds(globalCollectionId)).toEqual(['T_2']);
            asChannel('selected-store');
            expect(await searchCollectionProductIds(storeCollectionId)).toEqual(['T_8']);
        });

        // The filters match variants in every Store, so a Store's Collection can match a global
        // Product that the Store doesn't sell. Its event is in the Store's context, and the Store's
        // search finds only its own catalog.
        it("indexes only the Store's catalog for a Store's Collection", async () => {
            const ownAndOtherId = await createCollection('selected-store', 'own-and-other', 'T_8', 'T_2');

            expect(await indexJobsOfOneFiltersJob([ownAndOtherId])).toEqual([
                ['update-scope', 'COMPLETED', null],
            ]);
            asChannel('selected-store');
            expect(await searchCollectionProductIds(ownAndOtherId)).toEqual(['T_8']);
        });

        // Updating or deleting a Collection publishes its event with every membership row, in the
        // context of the Store that made the change, which doesn't have every variant.
        it("indexes only the Store's catalog when a Store's Collection is renamed or deleted", async () => {
            const ownAndOtherId = await createCollection(
                'selected-store',
                'renamed-own-and-other',
                'T_8',
                'T_2',
            );
            await awaitRunningJobs(adminClient, 30_000);
            asChannel('selected-store');

            expect(
                await indexJobsOf(() =>
                    adminClient.query(updateCollectionDocument, {
                        input: {
                            id: ownAndOtherId,
                            translations: [{ languageCode: LanguageCode.en, name: 'Renamed' }],
                        },
                    }),
                ),
            ).toEqual([['update-scope', 'COMPLETED', null]]);
            expect(await searchCollectionProductIds(ownAndOtherId)).toEqual(['T_8']);

            expect(
                await indexJobsOf(() => adminClient.query(deleteCollectionDocument, { id: ownAndOtherId })),
            ).toEqual([['update-scope', 'COMPLETED', null]]);
            expect(await searchCollectionProductIds(ownAndOtherId)).toEqual([]);
        });

        // The indexer loads each Product in the Stores which its rows are written for, not in the
        // Store of the job's context: a global context loads in the default Store, which doesn't
        // need to have a Store's own Product.
        it('indexes a global Collection which matches a Product owned by a SELECTED Store', async () => {
            asChannel('selected-store');
            const { createProduct: product } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Owned by the SELECTED Store',
                            slug: 'owned-by-selected-store',
                            description: '',
                        },
                    ],
                },
            });
            await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: product.id,
                        sku: 'OWNED-BY-SELECTED-STORE',
                        price: 100,
                        translations: [
                            { languageCode: LanguageCode.en, name: 'Owned by the SELECTED Store' },
                        ],
                    },
                ],
            });
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            // A Product created in a Store also gets a row in the default Store, which the API
            // can't remove. Without it, the default Store, the Store of a global context, doesn't
            // have the Product, as with rows which were written in another way.
            const defaultChannel = await server.app.get(ChannelService).getDefaultChannel();
            await server.app
                .get(TransactionalConnection)
                .rawConnection.createQueryBuilder()
                .relation(Product, 'channels')
                .of(numericId(product.id))
                .remove(defaultChannel.id);
            const globalCollectionId = await createCollection(
                E2E_DEFAULT_CHANNEL_TOKEN,
                'matches-a-store-product',
                product.id,
            );
            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: selectedChannelId, collectionIds: [globalCollectionId] },
            });

            expect(await indexJobsOfOneFiltersJob([globalCollectionId])).toEqual([
                ['update-scope', 'COMPLETED', null],
            ]);
            asChannel('selected-store');
            expect(await searchCollectionProductIds(globalCollectionId)).toEqual([product.id]);
        });

        // An edit in a Store's context is indexed in every Store which has the Collection's
        // variants, not only in the Store of the context.
        it("indexes a global Collection edited with a Store's token in the other Stores", async () => {
            const globalCollectionId = await createCollection(
                E2E_DEFAULT_CHANNEL_TOKEN,
                'edited-from-a-store',
                'T_2',
            );
            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: selectedChannelId, collectionIds: [globalCollectionId] },
            });
            asChannel('selected-store');

            expect(
                await indexJobsOf(() =>
                    adminClient.query(updateCollectionDocument, {
                        input: {
                            id: globalCollectionId,
                            translations: [{ languageCode: LanguageCode.en, slug: 'edited-in-a-store' }],
                        },
                    }),
                ),
            ).toEqual([['update-scope', 'COMPLETED', null]]);
            asChannel('all-store');
            expect(await searchIndexedProductIds({ collectionSlug: 'edited-in-a-store' })).toEqual(['T_2']);
        });

        // A global Collection's filters run in a global context, which is in the default Channel.
        // Each Store's rows are still written in the Store's own languages.
        it("writes a Store's rows in its own languages for a global Collection", async () => {
            await adminClient.query(updateChannelDocument, {
                input: { id: allChannelId, availableLanguageCodes: [LanguageCode.en, LanguageCode.de] },
            });
            // Rebuilt in the Store's context, so that the Store has rows in both languages
            asChannel('all-store');
            await adminClient.query(reindexDocument);
            await awaitRunningJobs(adminClient, 30_000);
            const globalCollectionId = await createCollection(
                E2E_DEFAULT_CHANNEL_TOKEN,
                'in-every-language',
                'T_8',
            );

            await adminClient.query(updateCollectionDocument, {
                input: { id: globalCollectionId, filters: [productIdFilter('T_2')] },
            });
            asChannel('all-store');
            expect(
                await searchIndexedProductIds({ collectionId: globalCollectionId }, LanguageCode.de),
            ).toEqual(['T_2']);
        });
    });

    // The change lists or unlists every global Product at once, with no ProductStoreEvent
    describe('changing globalCatalog', () => {
        let switchChannelId: string;
        const events: StoreGlobalCatalogEvent[] = [];

        beforeAll(async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            switchChannelId = await createChannel('switch-store');
            server.app
                .get(EventBus)
                .ofType(StoreGlobalCatalogEvent)
                .subscribe(event => events.push(event));
        });

        async function setGlobalCatalog(globalCatalog: StoreGlobalCatalogInput) {
            events.length = 0;
            await adminClient.query(setGlobalCatalogDocument, { id: switchChannelId, globalCatalog });
        }

        it('to ALL publishes the change and reindexes the Store, so its global Products are found', async () => {
            asChannel('switch-store');
            expect(await searchProductIds('laptop')).not.toContain('T_1');
            await setGlobalCatalog(StoreGlobalCatalogInput.ALL);
            await vi.waitFor(() => expect(events.length).toBe(1));
            expect(String(events[0].store.id)).toBe(switchChannelId.replace(/^T_/, ''));
            expect(events[0].store.globalCatalog).toBe(StoreGlobalCatalog.ALL);
            expect(events[0].previous).toBe(StoreGlobalCatalog.SELECTED);
            // The plugin adds the reindex job after the event, so awaitRunningJobs may run before it exists
            await vi.waitFor(async () => expect(await searchProductIds('laptop')).toContain('T_1'), {
                timeout: 10_000,
            });
        });

        it('to the same value publishes nothing', async () => {
            await setGlobalCatalog(StoreGlobalCatalogInput.ALL);
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(events).toEqual([]);
        });

        it('back to SELECTED takes them out of its search', async () => {
            asChannel('switch-store');
            await setGlobalCatalog(StoreGlobalCatalogInput.SELECTED);
            await vi.waitFor(() => expect(events.length).toBe(1));
            expect(events[0].previous).toBe(StoreGlobalCatalog.ALL);
            await vi.waitFor(async () => expect(await searchProductIds('laptop')).not.toContain('T_1'), {
                timeout: 10_000,
            });
        });
    });
});
