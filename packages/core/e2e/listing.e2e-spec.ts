import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    GlobalFlag,
    LanguageCode,
    AssortmentMode,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    EventBus,
    Listing,
    ListingEvent,
    ListingStatus,
    mergeConfig,
    PriceListEntry,
    Product,
    ProductStore,
    ProductVariant,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createProductDocument,
    createProductVariantsDocument,
    getProductListDocument,
    getProductWithVariantListDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, searchProductsShopDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';

const adminVariantsDocument = graphql(`
    query ListingAdminVariants($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                storeListingStatus
                price
                storeIds
            }
        }
    }
`);

const updateStoreDocument = graphql(`
    mutation ListingUpdateStore($input: UpdateStoreInput!) {
        updateStore(input: $input) {
            id
        }
    }
`);

const setProductsStoreListingDocument = graphql(`
    mutation ListingSetProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const setVariantsStoreListingDocument = graphql(`
    mutation ListingSetVariants($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
        }
    }
`);

const deleteStoreDocument = graphql(`
    mutation ListingDeleteStore($id: ID!) {
        deleteStore(id: $id) {
            result
        }
    }
`);

const shopProductDocument = shopGraphql(`
    query ListingShopProduct($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
                price
                priceWithTax
            }
        }
    }
`);

// A Listing is the shop's offer of a variant in a Store. Its status says whether the variant is
// on sale there. An ALL_EXCEPT Store lists a global variant without a Listing, as if it were LISTED.
const storeListingStatusesDocument = graphql(`
    query ListingStoreListingStatuses($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
                storeListingStatus
            }
        }
    }
`);

const productStoreListingsDocument = graphql(`
    query ListingProductStoreListings($productId: ID!) {
        productStoreListings(productId: $productId) {
            items {
                storeId
                status
            }
        }
    }
`);

const createSellerDocument = graphql(`
    mutation ListingCreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const collectionStoreListingStatusesDocument = graphql(`
    query ListingCollectionStoreListingStatuses($options: CollectionListOptions) {
        collections(options: $options) {
            items {
                id
                storeListingStatus
            }
        }
    }
`);

const shopProductIdsDocument = shopGraphql(`
    query ListingShopProductIds($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
            }
        }
    }
`);

describe('Listing', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: false }), DefaultJobQueuePlugin],
        }),
    );
    const events: ListingEvent[] = [];
    let selectedStoreId: string;
    let allStoreId: string;

    const numericId = (id: string) => Number(id.replace('T_', ''));

    function asStore(token: string) {
        adminClient.setSalesChannelToken(token);
        shopClient.setSalesChannelToken(token);
    }

    function setVariantsListing(storeId: string, productVariantIds: string[], status: StoreListingStatus) {
        return adminClient.query(setVariantsStoreListingDocument, {
            input: { productVariantIds, storeIds: [storeId], status },
        });
    }

    function listings() {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(Listing);
    }

    function listing(variantId: string, storeId: string) {
        return listings().findOneBy({
            productVariantId: numericId(variantId),
            storeId: numericId(storeId),
        });
    }

    async function createListingStore(code: string) {
        asStore(E2E_DEFAULT_CHANNEL_TOKEN);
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

    async function adminVariant(id: string) {
        const { productVariants } = await adminClient.query(adminVariantsDocument, {
            options: { filter: { id: { eq: id } } },
        });
        return productVariants.items[0];
    }

    async function shopVariantIds(productId: string) {
        const { product } = await shopClient.query(shopProductDocument, { id: productId });
        return product?.variants.map(v => v.id) ?? [];
    }

    async function shopVariant(productId: string, variantId: string) {
        const { product } = await shopClient.query(shopProductDocument, { id: productId });
        return product?.variants.find(v => v.id === variantId);
    }

    // The events are published after the mutation's transaction commits.
    async function eventsFor(variantId: string, count: number) {
        const matching = () =>
            events.filter(e => String(e.productVariant.id) === String(numericId(variantId)));
        const deadline = Date.now() + 5000;
        while (matching().length < count && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        return matching().map(e => ({ store: String(e.store.id), seller: e.seller, status: e.status }));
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
            .ofType(ListingEvent)
            .subscribe(event => events.push(event));
        selectedStoreId = await createListingStore('listing-selected');
        allStoreId = await createListingStore('listing-all');
        await adminClient.query(updateStoreDocument, {
            input: { id: allStoreId, globalCatalog: AssortmentMode.ALL_EXCEPT },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('in an ONLY Store', () => {
        it('assigning a variant writes a LISTED shop Listing', async () => {
            asStore(E2E_DEFAULT_CHANNEL_TOKEN);
            await setVariantsListing(selectedStoreId, ['T_5'], StoreListingStatus.LISTED);

            const row = await listing('T_5', selectedStoreId);
            expect(row).toMatchObject({ status: ListingStatus.LISTED, sellerId: null });
            expect(await eventsFor('T_5', 1)).toEqual([
                {
                    store: String(numericId(selectedStoreId)),
                    seller: null,
                    status: { before: null, after: ListingStatus.LISTED },
                },
            ]);
            asStore('listing-selected');
            expect(await shopVariantIds('T_2')).toEqual(['T_5']);
        });

        it('a variant without a Listing is not in the Store', async () => {
            asStore('listing-selected');
            expect(await listing('T_6', selectedStoreId)).toBeNull();
            expect(await adminVariant('T_6')).toBeUndefined();
        });

        it('pausing takes it off sale, in the shop, the Admin API and search', async () => {
            asStore('listing-selected');
            await setVariantsListing(selectedStoreId, ['T_5'], StoreListingStatus.PAUSED);

            expect((await listing('T_5', selectedStoreId))?.status).toBe(ListingStatus.PAUSED);
            expect((await eventsFor('T_5', 2))[1].status).toEqual({
                before: ListingStatus.LISTED,
                after: ListingStatus.PAUSED,
            });
            expect((await adminVariant('T_5'))?.storeListingStatus).toBe(StoreListingStatus.PAUSED);
            const { productVariants } = await adminClient.query(adminVariantsDocument, {
                options: { filter: { storeListingStatus: { eq: StoreListingStatus.PAUSED } } },
            });
            expect(productVariants.items.map(v => v.id)).toEqual(['T_5']);
            // The variantList of a Product is not scoped by the Store, and joins the Listing for the filter
            const variantListIds = async (status: StoreListingStatus) => {
                const { product } = await adminClient.query(getProductWithVariantListDocument, {
                    id: 'T_2',
                    variantListOptions: { filter: { storeListingStatus: { eq: status } } },
                });
                return product?.variantList.items.map(v => v.id);
            };
            expect(await variantListIds(StoreListingStatus.PAUSED)).toEqual(['T_5']);
            expect(await variantListIds(StoreListingStatus.LISTED)).toEqual([]);
            expect(await shopVariantIds('T_2')).toEqual([]);
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_5',
                quantity: 1,
            });
            expect(addItemToOrder).toEqual(
                expect.objectContaining({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'UNAVAILABLE',
                }),
            );
        });

        it('unpausing puts it back on sale', async () => {
            asStore('listing-selected');
            await setVariantsListing(selectedStoreId, ['T_5'], StoreListingStatus.LISTED);

            expect((await listing('T_5', selectedStoreId))?.status).toBe(ListingStatus.LISTED);
            expect((await eventsFor('T_5', 3))[2].status).toEqual({
                before: ListingStatus.PAUSED,
                after: ListingStatus.LISTED,
            });
            expect((await adminVariant('T_5'))?.storeListingStatus).toBe(StoreListingStatus.LISTED);
            expect(await shopVariantIds('T_2')).toEqual(['T_5']);
            await awaitRunningJobs(adminClient, 30_000);
            const { search } = await shopClient.query(searchProductsShopDocument, {
                input: { term: 'curvy', groupByProduct: false },
            });
            expect(search.items.map(i => i.productVariantId)).toEqual(['T_5']);
        });

        it('removing a variant deletes its Listing', async () => {
            asStore(E2E_DEFAULT_CHANNEL_TOKEN);
            await setVariantsListing(selectedStoreId, ['T_5'], StoreListingStatus.NOT_LISTED);

            expect(await listing('T_5', selectedStoreId)).toBeNull();
            expect((await eventsFor('T_5', 4))[3].status).toEqual({
                before: ListingStatus.LISTED,
                after: null,
            });
        });
    });

    describe('in an ALL_EXCEPT Store', () => {
        // The storeListingStatus filter reads a Product which the Store lists without a row as LISTED
        it('filters a Product listed without a row as LISTED', async () => {
            asStore('listing-all');
            const productStores = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(ProductStore);
            expect(
                await productStores.findOneBy({ productId: 1, storeId: numericId(allStoreId) }),
            ).toBeNull();
            const productIds = async (status: StoreListingStatus) => {
                const { products } = await adminClient.query(getProductListDocument, {
                    options: { filter: { storeListingStatus: { eq: status } }, take: 100 },
                });
                return products.items.map(p => p.id);
            };
            expect(await productIds(StoreListingStatus.LISTED)).toContain('T_1');
            expect(await productIds(StoreListingStatus.PAUSED)).not.toContain('T_1');
        });

        it('lists a global variant without a Listing', async () => {
            asStore('listing-all');
            expect(await listing('T_1', allStoreId)).toBeNull();
            const variant = await adminVariant('T_1');
            expect(variant?.storeListingStatus).toBe(StoreListingStatus.LISTED);
            expect(variant?.storeIds).toEqual([allStoreId]);
        });

        // A global variant has the global price in every Store, until the Store sets its own
        it('sells it at its global price', async () => {
            asStore('listing-all');
            expect(await shopVariantIds('T_1')).toContain('T_1');
            asStore(E2E_DEFAULT_CHANNEL_TOKEN);
            const globalPrice = (await adminVariant('T_1'))?.price;
            asStore('listing-all');
            expect((await shopVariant('T_1', 'T_1'))?.price).toBe(globalPrice);
        });

        it("sells it at the Store's own price once it has one there, still without a Listing", async () => {
            asStore('listing-all');
            await adminClient.query(updateProductVariantsDocument, { input: [{ id: 'T_1', price: 1000 }] });

            expect(await listing('T_1', allStoreId)).toBeNull();
            // The Store's prices include tax
            expect((await shopVariant('T_1', 'T_1'))?.priceWithTax).toBe(1000);
        });

        // The lowest stockOnHand is the lowest out-of-stock threshold of the Stores that track
        // the variant, which include those of the Stores listing it without a Listing row.
        it('limits stockOnHand by the threshold of a Store that lists the variant without a Listing', async () => {
            asStore(E2E_DEFAULT_CHANNEL_TOKEN);
            const stores = server.app.get(TransactionalConnection).rawConnection.getRepository(Store);
            const defaultStore = await stores.findOneByOrFail({ id: 1 });
            const updateStore = (id: string, trackInventory: boolean, outOfStockThreshold: number) =>
                adminClient.query(updateStoreDocument, {
                    input: { id, trackInventory, outOfStockThreshold },
                });
            const updateVariant = (input: Record<string, unknown>) =>
                adminClient.query(updateProductVariantsDocument, { input: [{ id: 'T_1', ...input }] });
            // Tracked only in the ALL_EXCEPT Store, whose threshold applies
            await updateVariant({ useStoreOutOfStockThreshold: true, trackInventory: GlobalFlag.INHERIT });
            await updateStore('T_1', false, 0);
            await updateStore(allStoreId, true, -3);
            try {
                await expect(updateVariant({ stockOnHand: -2 })).resolves.toBeDefined();
                await expect(updateVariant({ stockOnHand: -4 })).rejects.toThrow(
                    'stockOnHand cannot be a negative value',
                );
            } finally {
                await updateVariant({ stockOnHand: 100 });
                await updateStore(allStoreId, false, 0);
                await updateStore('T_1', defaultStore.trackInventory, defaultStore.outOfStockThreshold ?? 0);
            }
        });

        it('pausing writes a PAUSED Listing, and unpausing sets it LISTED', async () => {
            asStore('listing-all');
            await setVariantsListing(allStoreId, ['T_1'], StoreListingStatus.PAUSED);
            expect((await listing('T_1', allStoreId))?.status).toBe(ListingStatus.PAUSED);
            // Listed without a row before, so as if LISTED
            expect((await eventsFor('T_1', 1))[0].status).toEqual({
                before: ListingStatus.LISTED,
                after: ListingStatus.PAUSED,
            });
            expect((await adminVariant('T_1'))?.storeListingStatus).toBe(StoreListingStatus.PAUSED);
            expect(await shopVariantIds('T_1')).not.toContain('T_1');

            await setVariantsListing(allStoreId, ['T_1'], StoreListingStatus.LISTED);
            expect((await listing('T_1', allStoreId))?.status).toBe(ListingStatus.LISTED);
            expect((await eventsFor('T_1', 2))[1].status).toEqual({
                before: ListingStatus.PAUSED,
                after: ListingStatus.LISTED,
            });
            expect(await shopVariantIds('T_1')).toContain('T_1');
        });

        it('removing a variant pauses it, and assigning it again relists it', async () => {
            asStore(E2E_DEFAULT_CHANNEL_TOKEN);
            await setVariantsListing(allStoreId, ['T_1'], StoreListingStatus.NOT_LISTED);
            expect((await listing('T_1', allStoreId))?.status).toBe(ListingStatus.PAUSED);
            // The Store still lists the variant as a paused member, so its price there is kept
            const prices = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceListEntry)
                .find({
                    where: {
                        productVariantId: 1,
                        priceList: { ownerStoreId: numericId(allStoreId), isBase: true },
                    },
                });
            expect(prices.map(p => p.price)).toEqual([1000]);
            const [, , removed] = await eventsFor('T_1', 3);
            expect(removed.status).toEqual({ before: ListingStatus.LISTED, after: ListingStatus.PAUSED });

            await setVariantsListing(allStoreId, ['T_1'], StoreListingStatus.LISTED);
            expect((await listing('T_1', allStoreId))?.status).toBe(ListingStatus.LISTED);
            const [, , , assigned] = await eventsFor('T_1', 4);
            expect(assigned.status).toEqual({ before: ListingStatus.PAUSED, after: ListingStatus.LISTED });
            asStore('listing-all');
            expect(await shopVariantIds('T_1')).toContain('T_1');
        });
    });

    // A new variant is listed wherever its Product is. Every ListingEvent of the create says so.
    it('a new variant gets created ListingEvents in each Store of its Product', async () => {
        // A Product created in a global context is global: no Store owns it
        adminClient.setSalesChannelToken(null);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Shared', slug: 'shared', description: '' },
                ],
            },
        });
        await adminClient.query(setProductsStoreListingDocument, {
            input: {
                productIds: [createProduct.id],
                storeIds: [selectedStoreId],
                status: StoreListingStatus.LISTED,
            },
        });
        // A global context has no currency, so a Store creates the variant
        asStore(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'SHARED-1',
                    price: 500,
                    translations: [{ languageCode: LanguageCode.en, name: 'Shared 1' }],
                },
            ],
        });
        const variantId = (createProductVariants[0] as { id: string }).id;

        const created = await eventsFor(variantId, 2);
        expect(created.map(e => e.store).sort()).toEqual(['1', String(numericId(selectedStoreId))].sort());
        expect(created.map(e => e.status)).toEqual([
            { before: null, after: ListingStatus.LISTED },
            { before: null, after: ListingStatus.LISTED },
        ]);
        expect(
            events
                .filter(e => String(e.productVariant.id) === String(numericId(variantId)))
                .map(e => e.variantCreated),
        ).toEqual([true, true]);
        // The ALL_EXCEPT Store lists the new global variant without a row, and gets no ListingEvent
        asStore('listing-all');
        expect((await adminVariant(variantId))?.storeIds).toEqual([allStoreId]);
        expect(
            events.some(
                e =>
                    String(e.store.id) === String(numericId(allStoreId)) &&
                    String(e.productVariant.id) === String(numericId(variantId)),
            ),
        ).toBe(false);
    });

    // The variants of a Product owned by a Store are listed in that Store without a Listing.
    it('lists the variants of a Store-owned Product in their owner Store without a Listing', async () => {
        asStore('listing-selected');
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Owned', slug: 'owned', description: '' },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'OWNED-1',
                    price: 500,
                    translations: [{ languageCode: LanguageCode.en, name: 'Owned 1' }],
                },
            ],
        });
        const variantId = (createProductVariants[0] as { id: string }).id;
        // Created with a Listing in the active Store, which owns the Product
        expect((await eventsFor(variantId, 1)).map(e => e.store)).toEqual([
            String(numericId(selectedStoreId)),
        ]);
        expect(
            events
                .filter(e => String(e.productVariant.id) === String(numericId(variantId)))
                .map(e => e.variantCreated),
        ).toEqual([true]);
        expect((await eventsFor(variantId, 1)).map(e => e.status)).toEqual([
            { before: null, after: ListingStatus.LISTED },
        ]);
        await listings().delete({
            productVariantId: numericId(variantId),
            storeId: numericId(selectedStoreId),
        });

        expect((await adminVariant(variantId))?.storeListingStatus).toBe(StoreListingStatus.LISTED);
        expect(await shopVariantIds(createProduct.id)).toEqual([variantId]);
    });

    // A unique index over (variant, Store, Seller) treats a NULL Seller as distinct; the scope key does not
    it('allows only one shop Listing per variant and Store', async () => {
        // The seed is a shared import, which writes no Listings, so the test writes its own
        const defaultStore = { productVariantId: 2, storeId: 1 };
        expect(await listings().findOneBy(defaultStore)).toBeNull();
        await listings().insert({ ...defaultStore, sellerId: null });
        try {
            await expect(listings().insert({ ...defaultStore, sellerId: null })).rejects.toThrow(
                /unique|duplicate/i,
            );
            // The same variant in another Store is a Listing of its own
            const otherStore = { productVariantId: 2, storeId: numericId(selectedStoreId) };
            expect(await listings().findOneBy(otherStore)).toBeNull();
            await listings().insert({ ...otherStore, sellerId: null });
            await listings().delete(otherStore);
        } finally {
            await listings().delete(defaultStore);
        }
    });

    it('deleting a Store deletes its Listings', async () => {
        const storeId = await createListingStore('listing-deleted');
        await setVariantsListing(storeId, ['T_9'], StoreListingStatus.LISTED);
        expect(await listing('T_9', storeId)).not.toBeNull();

        const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: storeId });
        expect(deleteStore.result).toBe('DELETED');
        expect(await listings().countBy({ storeId: numericId(storeId) })).toBe(0);
    });

    // The storeListingStatus field, the storeListingStatus filter of a list of the Store's members
    // and productStoreListings give each Product the same status. A Product without a row is
    // LISTED only if the Store has it implicitly, also when a Seller's Listing makes it a member.
    it('gives the same storeListingStatus in the field, the list filter and productStoreListings', async () => {
        const storeId = await createListingStore('listing-agree');
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const expected: Record<string, StoreListingStatus> = {
            // A row which lists it
            T_10: StoreListingStatus.LISTED,
            // A row which pauses it
            T_11: StoreListingStatus.PAUSED,
            // No row, owned by the Store
            T_12: StoreListingStatus.LISTED,
            // No row, not a member
            T_13: StoreListingStatus.NOT_LISTED,
            // No row, a member through a Seller's Listing
            T_14: StoreListingStatus.NOT_LISTED,
        };
        const ids = Object.keys(expected);
        await adminClient.query(setProductsStoreListingDocument, {
            input: { productIds: ['T_10'], storeIds: [storeId], status: StoreListingStatus.LISTED },
        });
        await adminClient.query(setProductsStoreListingDocument, {
            input: { productIds: ['T_11'], storeIds: [storeId], status: StoreListingStatus.PAUSED },
        });
        await connection.getRepository(Product).update(12, { ownerStoreId: numericId(storeId) });
        const { createSeller } = await adminClient.query(createSellerDocument, {
            input: { name: 'Listing agreement Seller' },
        });
        const sellerVariant = await connection
            .getRepository(ProductVariant)
            .findOneByOrFail({ productId: 14 });
        await listings().insert({
            productVariantId: sellerVariant.id,
            storeId: numericId(storeId),
            sellerId: numericId(createSeller.id),
            status: ListingStatus.LISTED,
        });
        try {
            // A global context reads the listings in every Store
            adminClient.setSalesChannelToken(null);
            for (const id of ids) {
                const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                    productId: id,
                });
                const status = productStoreListings.items.find(item => item.storeId === storeId)?.status;
                expect({ id, status }).toEqual({ id, status: expected[id] });
            }

            asStore('listing-agree');
            const { products } = await adminClient.query(storeListingStatusesDocument, {
                options: { filter: { id: { in: ids } } },
            });
            const members = ids.filter(id => id !== 'T_13');
            expect(Object.fromEntries(products.items.map(p => [p.id, p.storeListingStatus]))).toEqual(
                Object.fromEntries(members.map(id => [id, expected[id]])),
            );
            for (const status of Object.values(StoreListingStatus)) {
                const { products: filtered } = await adminClient.query(storeListingStatusesDocument, {
                    options: { filter: { id: { in: ids }, storeListingStatus: { eq: status } } },
                });
                expect({ status, ids: filtered.items.map(p => p.id).sort() }).toEqual({
                    status,
                    ids: members.filter(id => expected[id] === status).sort(),
                });
            }

            // The ProductVariant and Collection lists of the Store build the same catalog conditions,
            // and the Shop API Product list the Seller offer condition inside them, which the
            // Postgres run of this suite checks
            const byStatus = (items: Array<{ id: string; storeListingStatus?: string | null }>) =>
                Object.fromEntries(
                    Object.values(StoreListingStatus).map(status => [
                        status,
                        items
                            .filter(item => item.storeListingStatus === status)
                            .map(item => item.id)
                            .sort(),
                    ]),
                );
            const { productVariants } = await adminClient.query(adminVariantsDocument, {
                options: { filter: { productId: { in: ids } }, take: 100 },
            });
            expect(
                productVariants.items.find(v => v.id === `T_${String(sellerVariant.id)}`)?.storeListingStatus,
            ).toBe(StoreListingStatus.NOT_LISTED);
            for (const status of Object.values(StoreListingStatus)) {
                const { productVariants: filtered } = await adminClient.query(adminVariantsDocument, {
                    options: {
                        filter: { productId: { in: ids }, storeListingStatus: { eq: status } },
                        take: 100,
                    },
                });
                expect(filtered.items.map(v => v.id).sort()).toEqual(byStatus(productVariants.items)[status]);
            }
            const { collections } = await adminClient.query(collectionStoreListingStatusesDocument, {
                options: { take: 100 },
            });
            for (const status of Object.values(StoreListingStatus)) {
                const { collections: filtered } = await adminClient.query(
                    collectionStoreListingStatusesDocument,
                    { options: { filter: { storeListingStatus: { eq: status } }, take: 100 } },
                );
                expect(filtered.items.map(c => c.id).sort()).toEqual(byStatus(collections.items)[status]);
            }
            const { products: shopProducts } = await shopClient.query(shopProductIdsDocument, {
                options: { filter: { id: { in: ids } } },
            });
            expect(shopProducts.items.map(p => p.id).sort()).toEqual(['T_10', 'T_12', 'T_14']);
        } finally {
            asStore(E2E_DEFAULT_CHANNEL_TOKEN);
            await connection.getRepository(Product).update(12, { ownerStoreId: null });
            await listings().delete({ sellerId: numericId(createSeller.id) });
        }
    });
});
