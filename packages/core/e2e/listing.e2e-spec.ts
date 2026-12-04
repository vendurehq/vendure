import {
    CurrencyCode,
    GlobalFlag,
    LanguageCode,
    StoreGlobalCatalog as StoreGlobalCatalogInput,
} from '@vendure/common/lib/generated-types';
import {
    Channel,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    EventBus,
    Listing,
    ListingEvent,
    ListingStatus,
    mergeConfig,
    PriceListEntry,
    ProductStore,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    assignProductToChannelDocument,
    assignProductVariantToChannelDocument,
    createChannelDocument,
    createProductDocument,
    createProductVariantsDocument,
    deleteChannelDocument,
    getProductListDocument,
    getProductWithVariantListDocument,
    removeProductVariantFromChannelDocument,
    updateChannelDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, searchProductsShopDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';

const adminVariantsDocument = graphql(`
    query ListingAdminVariants($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                enabledInChannel
                price
                channels {
                    id
                }
            }
        }
    }
`);

const setGlobalCatalogDocument = graphql(`
    mutation ListingSetGlobalCatalog($id: ID!, $globalCatalog: StoreGlobalCatalog!) {
        updateChannel(input: { id: $id, globalCatalog: $globalCatalog }) {
            ... on Channel {
                id
            }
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
// on sale there. An ALL Store lists a global variant without a Listing, as if it were APPROVED.
describe('Listing', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: false }), DefaultJobQueuePlugin],
        }),
    );
    const events: ListingEvent[] = [];
    let selectedChannelId: string;
    let allChannelId: string;

    const numericId = (id: string) => Number(id.replace('T_', ''));

    function asChannel(token: string) {
        adminClient.setChannelToken(token);
        shopClient.setChannelToken(token);
    }

    function listings() {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(Listing);
    }

    function listing(variantId: string, channelId: string) {
        return listings().findOneBy({
            productVariantId: numericId(variantId),
            storeId: numericId(channelId),
        });
    }

    async function createChannel(code: string) {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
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

    async function setEnabledInChannel(variantId: string, enabledInChannel: boolean) {
        await adminClient.query(updateProductVariantsDocument, {
            input: [{ id: variantId, enabledInChannel }],
        });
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
        selectedChannelId = await createChannel('listing-selected');
        allChannelId = await createChannel('listing-all');
        await adminClient.query(setGlobalCatalogDocument, {
            id: allChannelId,
            globalCatalog: StoreGlobalCatalogInput.ALL,
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('in a SELECTED Store', () => {
        it('assigning a variant writes an APPROVED shop Listing', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignProductVariantToChannelDocument, {
                input: { channelId: selectedChannelId, productVariantIds: ['T_5'], priceFactor: 1 },
            });

            const row = await listing('T_5', selectedChannelId);
            expect(row).toMatchObject({ status: ListingStatus.APPROVED, sellerId: null });
            expect(await eventsFor('T_5', 1)).toEqual([
                {
                    store: String(numericId(selectedChannelId)),
                    seller: null,
                    status: { before: null, after: ListingStatus.APPROVED },
                },
            ]);
            asChannel('listing-selected');
            expect(await shopVariantIds('T_2')).toEqual(['T_5']);
        });

        it('a variant without a Listing is not in the Store', async () => {
            asChannel('listing-selected');
            expect(await listing('T_6', selectedChannelId)).toBeNull();
            expect(await adminVariant('T_6')).toBeUndefined();
        });

        it('pausing takes it off sale, in the shop, the Admin API and search', async () => {
            asChannel('listing-selected');
            await setEnabledInChannel('T_5', false);

            expect((await listing('T_5', selectedChannelId))?.status).toBe(ListingStatus.PAUSED);
            expect((await eventsFor('T_5', 2))[1].status).toEqual({
                before: ListingStatus.APPROVED,
                after: ListingStatus.PAUSED,
            });
            expect((await adminVariant('T_5'))?.enabledInChannel).toBe(false);
            const { productVariants } = await adminClient.query(adminVariantsDocument, {
                options: { filter: { enabledInChannel: { eq: false } } },
            });
            expect(productVariants.items.map(v => v.id)).toEqual(['T_5']);
            // The variantList of a Product is not scoped by channelId, and joins the Listing for the filter
            const variantListIds = async (enabledInChannel: boolean) => {
                const { product } = await adminClient.query(getProductWithVariantListDocument, {
                    id: 'T_2',
                    variantListOptions: { filter: { enabledInChannel: { eq: enabledInChannel } } },
                });
                return product?.variantList.items.map(v => v.id);
            };
            expect(await variantListIds(false)).toEqual(['T_5']);
            expect(await variantListIds(true)).toEqual([]);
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
            asChannel('listing-selected');
            await setEnabledInChannel('T_5', true);

            expect((await listing('T_5', selectedChannelId))?.status).toBe(ListingStatus.APPROVED);
            expect((await eventsFor('T_5', 3))[2].status).toEqual({
                before: ListingStatus.PAUSED,
                after: ListingStatus.APPROVED,
            });
            expect((await adminVariant('T_5'))?.enabledInChannel).toBe(true);
            expect(await shopVariantIds('T_2')).toEqual(['T_5']);
            await awaitRunningJobs(adminClient, 30_000);
            const { search } = await shopClient.query(searchProductsShopDocument, {
                input: { term: 'curvy', groupByProduct: false },
            });
            expect(search.items.map(i => i.productVariantId)).toEqual(['T_5']);
        });

        it('removing a variant deletes its Listing', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(removeProductVariantFromChannelDocument, {
                input: { channelId: selectedChannelId, productVariantIds: ['T_5'] },
            });

            expect(await listing('T_5', selectedChannelId)).toBeNull();
            expect((await eventsFor('T_5', 4))[3].status).toEqual({
                before: ListingStatus.APPROVED,
                after: null,
            });
        });
    });

    describe('in an ALL Store', () => {
        // The enabledInChannel filter also lists a Product which the Store lists without a row
        it('filters a Product listed without a row as enabledInChannel', async () => {
            asChannel('listing-all');
            const productStores = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(ProductStore);
            expect(
                await productStores.findOneBy({ productId: 1, storeId: numericId(allChannelId) }),
            ).toBeNull();
            const productIds = async (enabledInChannel: boolean) => {
                const { products } = await adminClient.query(getProductListDocument, {
                    options: { filter: { enabledInChannel: { eq: enabledInChannel } }, take: 100 },
                });
                return products.items.map(p => p.id);
            };
            expect(await productIds(true)).toContain('T_1');
            expect(await productIds(false)).not.toContain('T_1');
        });

        it('lists a global variant without a Listing', async () => {
            asChannel('listing-all');
            expect(await listing('T_1', allChannelId)).toBeNull();
            const variant = await adminVariant('T_1');
            expect(variant?.enabledInChannel).toBe(true);
            expect(variant?.channels.map(c => c.id)).toEqual([allChannelId]);
        });

        // A global variant has the global price in every Store, until the Store sets its own
        it('sells it at its global price', async () => {
            asChannel('listing-all');
            expect(await shopVariantIds('T_1')).toContain('T_1');
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const globalPrice = (await adminVariant('T_1'))?.price;
            asChannel('listing-all');
            expect((await shopVariant('T_1', 'T_1'))?.price).toBe(globalPrice);
        });

        it("sells it at the Store's own price once it has one there, still without a Listing", async () => {
            asChannel('listing-all');
            await adminClient.query(updateProductVariantsDocument, { input: [{ id: 'T_1', price: 1000 }] });

            expect(await listing('T_1', allChannelId)).toBeNull();
            // The Store's prices include tax
            expect((await shopVariant('T_1', 'T_1'))?.priceWithTax).toBe(1000);
        });

        // The lowest stockOnHand is the lowest out-of-stock threshold of the Channels that track
        // the variant, which include those of the Stores listing it without a Listing row.
        it('limits stockOnHand by the threshold of a Store that lists the variant without a Listing', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const channels = server.app.get(TransactionalConnection).rawConnection.getRepository(Channel);
            const defaultChannel = await channels.findOneByOrFail({ id: 1 });
            const updateChannel = (id: string, trackInventory: boolean, outOfStockThreshold: number) =>
                adminClient.query(updateChannelDocument, {
                    input: { id, trackInventory, outOfStockThreshold },
                });
            const updateVariant = (input: Record<string, unknown>) =>
                adminClient.query(updateProductVariantsDocument, { input: [{ id: 'T_1', ...input }] });
            // Tracked only in the ALL Store, whose threshold applies
            await updateVariant({ useGlobalOutOfStockThreshold: true, trackInventory: GlobalFlag.INHERIT });
            await updateChannel('T_1', false, 0);
            await updateChannel(allChannelId, true, -3);
            try {
                await expect(updateVariant({ stockOnHand: -2 })).resolves.toBeDefined();
                await expect(updateVariant({ stockOnHand: -4 })).rejects.toThrow(
                    'stockOnHand cannot be a negative value',
                );
            } finally {
                await updateVariant({ stockOnHand: 100 });
                await updateChannel(allChannelId, false, 0);
                await updateChannel(
                    'T_1',
                    defaultChannel.trackInventory,
                    defaultChannel.outOfStockThreshold ?? 0,
                );
            }
        });

        it('pausing writes a PAUSED Listing, and unpausing sets it APPROVED', async () => {
            asChannel('listing-all');
            await setEnabledInChannel('T_1', false);
            expect((await listing('T_1', allChannelId))?.status).toBe(ListingStatus.PAUSED);
            // Listed without a row before, so as if APPROVED
            expect((await eventsFor('T_1', 1))[0].status).toEqual({
                before: ListingStatus.APPROVED,
                after: ListingStatus.PAUSED,
            });
            expect((await adminVariant('T_1'))?.enabledInChannel).toBe(false);
            expect(await shopVariantIds('T_1')).not.toContain('T_1');

            await setEnabledInChannel('T_1', true);
            expect((await listing('T_1', allChannelId))?.status).toBe(ListingStatus.APPROVED);
            expect((await eventsFor('T_1', 2))[1].status).toEqual({
                before: ListingStatus.PAUSED,
                after: ListingStatus.APPROVED,
            });
            expect(await shopVariantIds('T_1')).toContain('T_1');
        });

        it('removing a variant pauses it, and assigning it again relists it', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(removeProductVariantFromChannelDocument, {
                input: { channelId: allChannelId, productVariantIds: ['T_1'] },
            });
            expect((await listing('T_1', allChannelId))?.status).toBe(ListingStatus.PAUSED);
            // The Store still lists the variant as a paused member, so its price there is kept
            const prices = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceListEntry)
                .find({
                    where: {
                        productVariantId: 1,
                        priceList: { ownerStoreId: numericId(allChannelId), isBase: true },
                    },
                });
            expect(prices.map(p => p.price)).toEqual([1000]);
            const [, , removed] = await eventsFor('T_1', 3);
            expect(removed.status).toEqual({ before: ListingStatus.APPROVED, after: ListingStatus.PAUSED });

            await adminClient.query(assignProductVariantToChannelDocument, {
                input: { channelId: allChannelId, productVariantIds: ['T_1'], priceFactor: 1 },
            });
            expect((await listing('T_1', allChannelId))?.status).toBe(ListingStatus.APPROVED);
            const [, , , assigned] = await eventsFor('T_1', 4);
            expect(assigned.status).toEqual({ before: ListingStatus.PAUSED, after: ListingStatus.APPROVED });
            asChannel('listing-all');
            expect(await shopVariantIds('T_1')).toContain('T_1');
        });
    });

    // A new variant is listed wherever its Product is. Every ListingEvent of the create says so.
    it('a new variant gets created ListingEvents in each Store of its Product', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Shared', slug: 'shared', description: '' },
                ],
            },
        });
        await adminClient.query(assignProductToChannelDocument, {
            input: { channelId: selectedChannelId, productIds: [createProduct.id] },
        });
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
        expect(created.map(e => e.store).sort()).toEqual(['1', String(numericId(selectedChannelId))].sort());
        expect(created.map(e => e.status)).toEqual([
            { before: null, after: ListingStatus.APPROVED },
            { before: null, after: ListingStatus.APPROVED },
        ]);
        expect(
            events
                .filter(e => String(e.productVariant.id) === String(numericId(variantId)))
                .map(e => e.variantCreated),
        ).toEqual([true, true]);
        // The ALL Store lists the new global variant without a row, and gets no ListingEvent
        asChannel('listing-all');
        expect((await adminVariant(variantId))?.channels.map(c => c.id)).toEqual([allChannelId]);
        expect(
            events.some(
                e =>
                    String(e.store.id) === String(numericId(allChannelId)) &&
                    String(e.productVariant.id) === String(numericId(variantId)),
            ),
        ).toBe(false);
    });

    // The variants of a Product owned by a Store are listed in that Store without a Listing.
    it('lists the variants of a Store-owned Product in their owner Store without a Listing', async () => {
        asChannel('listing-selected');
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
        // Created with a Listing in the active Store and in the default one
        expect((await eventsFor(variantId, 2)).map(e => e.store).sort()).toEqual(
            [String(numericId(selectedChannelId)), '1'].sort(),
        );
        expect(
            events
                .filter(e => String(e.productVariant.id) === String(numericId(variantId)))
                .map(e => e.variantCreated),
        ).toEqual([true, true]);
        expect((await eventsFor(variantId, 2)).map(e => e.status)).toEqual([
            { before: null, after: ListingStatus.APPROVED },
            { before: null, after: ListingStatus.APPROVED },
        ]);
        await listings().delete({
            productVariantId: numericId(variantId),
            storeId: numericId(selectedChannelId),
        });

        expect((await adminVariant(variantId))?.enabledInChannel).toBe(true);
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
            const otherStore = { productVariantId: 2, storeId: numericId(selectedChannelId) };
            expect(await listings().findOneBy(otherStore)).toBeNull();
            await listings().insert({ ...otherStore, sellerId: null });
            await listings().delete(otherStore);
        } finally {
            await listings().delete(defaultStore);
        }
    });

    it('deleting a Channel deletes the Listings of its Store', async () => {
        const channelId = await createChannel('listing-deleted');
        await adminClient.query(assignProductVariantToChannelDocument, {
            input: { channelId, productVariantIds: ['T_9'], priceFactor: 1 },
        });
        expect(await listing('T_9', channelId)).not.toBeNull();

        const { deleteChannel } = await adminClient.query(deleteChannelDocument, { id: channelId });
        expect(deleteChannel.result).toBe('DELETED');
        expect(await listings().countBy({ storeId: numericId(channelId) })).toBe(0);
    });
});
