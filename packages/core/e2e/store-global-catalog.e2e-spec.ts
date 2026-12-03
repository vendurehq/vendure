import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    CollectionStore,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    EventBus,
    mergeConfig,
    ProductStore,
    ProductStoreEvent,
    Store,
    StoreGlobalCatalog,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { reindexDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    assignProductToChannelDocument,
    assignProductVariantToChannelDocument,
    createChannelDocument,
    createCollectionDocument,
    removeProductFromChannelDocument,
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

// A Store with globalCatalog ALL lists every global Product and Collection, also without a row.
// A row with enabled false takes it off sale. A Store with SELECTED lists only those with a row.
describe('Store globalCatalog', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: false }), DefaultJobQueuePlugin],
        }),
    );
    const productEvents: ProductStoreEvent[] = [];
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
        const { createChannel: channel } = await adminClient.query(createChannelDocument, {
            input: {
                code,
                token: code,
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        return (channel as { id: string }).id;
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
        server.app
            .get(EventBus)
            .ofType(ProductStoreEvent)
            .subscribe(event => productEvents.push(event));
        await createChannel('selected-store');
        allChannelId = await createChannel('all-store');
        await repository(Store).update(numericId(allChannelId), { globalCatalog: StoreGlobalCatalog.ALL });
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
    });

    describe('a global Product without a row', () => {
        beforeAll(async () => {
            await repository(ProductStore).delete({ productId: 1, storeId: 1 });
        });

        it('is found and listed by the Admin API of an ALL Store, enabled', async () => {
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_1' });
            expect(product?.enabledInChannel).toBe(true);
            expect(product?.channels.map(c => c.id)).toContain('T_1');
            const { products } = await adminClient.query(adminProductsDocument);
            expect(products.items.map(p => p.id)).toContain('T_1');
        });

        it('is on sale in the Shop API and in search', async () => {
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
            // Rebuilt from the Store's rows, which no longer include the Product
            await adminClient.query(reindexDocument);
            expect(await shopProductIds()).toContain('T_1');
            expect(await searchProductIds('laptop')).toContain('T_1');
        });

        // Its variants are assigned to Channels as before, so it has none in a Store it was never
        // assigned to: it is listed there, but can't be bought, and search doesn't find it.
        it('is listed in another ALL Store, which it was never assigned to, without variants', async () => {
            asChannel('all-store');
            const { product } = await shopClient.query(shopProductDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
            expect(product?.variants).toEqual([]);
            const { product: adminProduct } = await adminClient.query(adminProductDocument, { id: 'T_1' });
            expect(adminProduct?.id).toBe('T_1');
            expect(adminProduct?.variants).toEqual([]);
            expect(await searchProductIds('laptop')).not.toContain('T_1');
        });

        it('is not in a SELECTED Store', async () => {
            asChannel('selected-store');
            const { product } = await adminClient.query(adminProductDocument, { id: 'T_1' });
            expect(product).toBeNull();
            expect(await shopProductIds()).not.toContain('T_1');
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

        it('is not in a SELECTED Store', async () => {
            asChannel('selected-store');
            const { collection } = await shopClient.query(shopCollectionDocument, { id: collectionId });
            expect(collection).toBeNull();
        });
    });
});
