import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, SortOrder } from '@vendure/common/lib/generated-types';
import {
    mergeConfig,
    ProductVariant,
    StockLevel,
    StockLocation,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import {
    testCreateStockLocationDocument,
    testDeleteStockLocationDocument,
    testGetStockLevelsForVariantDocument,
    testGetStockLocationsListDocument,
    testSetStockLevelInLocationDocument,
    testUpdateStockLocationDocument,
} from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { FragmentOf as ShopFragmentOf } from './graphql/graphql-shop';
import {
    createProductDocument,
    createProductVariantsDocument,
    getProductWithVariantsDocument,
} from './graphql/shared-definitions';
import {
    getProductWithStockLevelDocument,
    localUpdatedOrderFragment,
    testOrderFragment,
} from './graphql/shop-definitions';
import { createSellerDocument } from './utils/marketplace-fixture';
import { listProductsInStores } from './utils/store-catalog-listing';
import {
    assignStockLocationsToStores,
    removeStockLocationsFromStores,
    removeStockLocationsFromStoresDocument,
} from './utils/store-stock-locations';

const createMarketDocument = graphql(`
    mutation CreateMarketWithStockLocations($input: CreateMarketInput!) {
        createMarket(input: $input) {
            id
        }
    }
`);

const deleteMarketDocument = graphql(`
    mutation DeleteMarketWithStockLocations($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`);

const createVariantIdDocument = graphql(`
    mutation StockLocationCreateVariantId($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`);

describe('Stock location', () => {
    const defaultStockLocationId = 'T_1';
    let secondStockLocationId: string;

    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: {
                paymentMethodHandlers: [testSuccessfulPaymentMethod],
            },
        }),
    );

    const orderGuard: ErrorResultGuard<
        ShopFragmentOf<typeof testOrderFragment> | ShopFragmentOf<typeof localUpdatedOrderFragment>
    > = createErrorResultGuard(input => !!input.lines);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-stock-control-multi.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('createStockLocation', async () => {
        const { createStockLocation } = await adminClient.query(testCreateStockLocationDocument, {
            input: {
                name: 'Second location',
                description: 'Second location description',
            },
        });

        expect(createStockLocation.name).toBe('Second location');
        expect(createStockLocation.description).toBe('Second location description');
        secondStockLocationId = createStockLocation.id;
    });

    it('updateStockLocation', async () => {
        const { updateStockLocation } = await adminClient.query(testUpdateStockLocationDocument, {
            input: {
                id: secondStockLocationId,
                name: 'Second location updated',
                description: 'Second location description updated',
            },
        });

        expect(updateStockLocation.name).toBe('Second location updated');
        expect(updateStockLocation.description).toBe('Second location description updated');
    });

    it('get stock locations list', async () => {
        const { stockLocations } = await adminClient.query(testGetStockLocationsListDocument, {
            options: {
                sort: {
                    id: SortOrder.ASC,
                },
            },
        });

        expect(stockLocations.items.length).toBe(2);
        expect(stockLocations.items[0].name).toBe('Default Stock Location');
        expect(stockLocations.items[1].name).toBe('Second location updated');
    });

    it('assign stock to second location', async () => {
        const { updateProductVariants } = await adminClient.query(testSetStockLevelInLocationDocument, {
            input: {
                id: 'T_1',
                stockLevels: [
                    {
                        stockLocationId: secondStockLocationId,
                        stockOnHand: 50,
                    },
                ],
            },
        });
        expect(
            updateProductVariants[0]?.stockLevels.find(sl => sl.stockLocationId === defaultStockLocationId),
        ).toEqual({
            stockOnHand: 100,
            stockAllocated: 0,
            stockLocationId: defaultStockLocationId,
        });
        expect(
            updateProductVariants[0]?.stockLevels.find(sl => sl.stockLocationId === secondStockLocationId),
        ).toEqual({
            stockOnHand: 50,
            stockAllocated: 0,
            stockLocationId: secondStockLocationId,
        });
    });

    it('delete second stock location and assign stock to default location', async () => {
        const { deleteStockLocation } = await adminClient.query(testDeleteStockLocationDocument, {
            input: {
                id: secondStockLocationId,
                transferToLocationId: defaultStockLocationId,
            },
        });

        expect(deleteStockLocation.result).toBe(DeletionResult.DELETED);

        const { productVariant } = await adminClient.query(testGetStockLevelsForVariantDocument, {
            id: 'T_1',
        });

        expect(productVariant?.stockLevels.length).toBe(1);
        expect(productVariant?.stockLevels[0]).toEqual({
            stockOnHand: 150,
            stockAllocated: 0,
            stockLocationId: defaultStockLocationId,
        });
    });

    it('cannot delete last remaining stock location', async () => {
        const { deleteStockLocation } = await adminClient.query(testDeleteStockLocationDocument, {
            input: {
                id: defaultStockLocationId,
            },
        });

        expect(deleteStockLocation.result).toBe(DeletionResult.NOT_DELETED);
        expect(deleteStockLocation.message).toBe('The last remaining StockLocation cannot be deleted');

        const { stockLocations } = await adminClient.query(testGetStockLocationsListDocument);

        expect(stockLocations.items.length).toBe(1);
    });

    describe('multi channel', () => {
        const SECOND_CHANNEL_TOKEN = 'second_channel_token';
        let channelStockLocationId: string;
        let secondChannelId: string;

        beforeAll(async () => {
            const { createStockLocation } = await adminClient.query(testCreateStockLocationDocument, {
                input: {
                    name: 'Channel location',
                },
            });
            channelStockLocationId = createStockLocation.id;
            const { storeId: secondStoreId } = await createStore(adminClient, {
                code: 'second-channel',
                token: SECOND_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            secondChannelId = secondStoreId;

            await listProductsInStores(adminClient, ['T_1'], [secondChannelId]);
        });

        it('stock location not visible in channel before being assigned', async () => {
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { stockLocations } = await adminClient.query(testGetStockLocationsListDocument);

            expect(stockLocations.items.length).toBe(0);
        });

        it('assign stock location to channel', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const assigned = await assignStockLocationsToStores(
                adminClient,
                [channelStockLocationId],
                [secondChannelId],
            );
            expect(assigned.length).toBe(1);
            expect(assigned[0].name).toBe('Channel location');
        });

        it('stock location visible in channel once assigned', async () => {
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { stockLocations } = await adminClient.query(testGetStockLocationsListDocument);

            expect(stockLocations.items.length).toBe(1);
            expect(stockLocations.items[0].name).toBe('Channel location');
        });

        it('listing a product in the Store seeds a StockLevel for the Store location (#4860)', async () => {
            // List another product now that the Store has its own stock location: the listing
            // should create a `stockOnHand: 0` StockLevel for that location, so per-Store inventory
            // is usable immediately (without manually setting any stock).
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product } = await adminClient.query(getProductWithVariantsDocument, { id: 'T_2' });
            const variantId = product!.variants[0].id;
            await listProductsInStores(adminClient, ['T_2'], [secondChannelId]);

            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { productVariant } = await adminClient.query(testGetStockLevelsForVariantDocument, {
                id: variantId,
            });

            expect(productVariant?.stockLevels.length).toBe(1);
            expect(productVariant?.stockLevels[0]).toEqual({
                stockOnHand: 0,
                stockAllocated: 0,
                stockLocationId: channelStockLocationId,
            });
        });

        it('assign stock to location in channel', async () => {
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { updateProductVariants } = await adminClient.query(testSetStockLevelInLocationDocument, {
                input: {
                    id: 'T_1',
                    stockLevels: [
                        {
                            stockLocationId: channelStockLocationId,
                            stockOnHand: 10,
                        },
                    ],
                },
            });
        });

        it('assigned variant stock level visible in channel', async () => {
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { productVariant } = await adminClient.query(testGetStockLevelsForVariantDocument, {
                id: 'T_1',
            });

            expect(productVariant?.stockLevels.length).toBe(1);
            expect(productVariant?.stockLevels[0]).toEqual({
                stockOnHand: 10,
                stockAllocated: 0,
                stockLocationId: channelStockLocationId,
            });
        });

        it('variant created in a channel records numeric stockOnHand at the channel location (#4741)', async () => {
            // Repro for OSS-645: creating a variant while operating in a non-default Store with a
            // numeric `stockOnHand` (as the Dashboard's inline create-variant table does) must record
            // that stock against the *active channel's* stock location, not the global default one.
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channel Stock Product',
                            slug: 'channel-stock-product',
                            description: 'Created in the second channel',
                        },
                    ],
                },
            });

            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'CHANNEL-STOCK-1',
                        optionIds: [],
                        price: 1000,
                        stockOnHand: 25,
                        translations: [{ languageCode: LanguageCode.en, name: 'Channel Stock Variant' }],
                    },
                ],
            });
            const createdVariant = createProductVariants[0];
            if (!createdVariant) {
                throw new Error('Expected a variant to be created');
            }

            const { productVariant } = await adminClient.query(testGetStockLevelsForVariantDocument, {
                id: createdVariant.id,
            });

            expect(productVariant?.stockLevels.length).toBe(1);
            expect(productVariant?.stockLevels[0]).toEqual({
                stockOnHand: 25,
                stockAllocated: 0,
                stockLocationId: channelStockLocationId,
            });
        });

        // The location must stay while a Market or SalesChannel list names it: without it, the
        // list could become empty, which allows all of the Store's locations
        describe('named in the stock location list of a Market', () => {
            let marketId: string;

            beforeAll(async () => {
                // A Market of another Store is created in a global context
                adminClient.setSalesChannelToken(null);
                const { createMarket } = await adminClient.query(createMarketDocument, {
                    input: {
                        storeId: secondChannelId,
                        code: 'listing-market',
                        currencyCode: CurrencyCode.GBP,
                        defaultLanguageCode: LanguageCode.en,
                        pricesIncludeTax: true,
                        stockLocationIds: [channelStockLocationId],
                    },
                });
                marketId = createMarket.id;
            });

            afterAll(async () => {
                adminClient.setSalesChannelToken(null);
                await adminClient.query(deleteMarketDocument, { id: marketId });
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('cannot remove the stock location from the channel', async () => {
                await expect(
                    adminClient.query(removeStockLocationsFromStoresDocument, {
                        input: { stockLocationIds: [channelStockLocationId], storeIds: [secondChannelId] },
                    }),
                ).rejects.toThrow(
                    'A StockLocation cannot be removed while these stock location lists name it: Market listing-market',
                );
            });

            it('cannot delete the stock location', async () => {
                const { deleteStockLocation } = await adminClient.query(testDeleteStockLocationDocument, {
                    input: { id: channelStockLocationId },
                });

                expect(deleteStockLocation).toEqual({
                    result: DeletionResult.NOT_DELETED,
                    message:
                        'The StockLocation cannot be deleted while these stock location lists name it: Market listing-market',
                });
            });
        });

        it('remove stock location from channel', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const removed = await removeStockLocationsFromStores(
                adminClient,
                [channelStockLocationId],
                [secondChannelId],
            );

            expect(removed.length).toBe(1);
            expect(removed[0].name).toBe('Channel location');
        });

        it('variant stock level no longer visible once removed from channel', async () => {
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { productVariant } = await adminClient.query(testGetStockLevelsForVariantDocument, {
                id: 'T_1',
            });

            expect(productVariant?.stockLevels.length).toBe(0);
        });

        // Cross-channel update protection
        // Verifies that a channel-scoped admin cannot update a StockLocation belonging
        // to another Store. This is the guard added by the channelId fix.
        describe('cross-Store update protection', () => {
            const CHANNEL_A_TOKEN = 'stock-loc-cross-Store-a';
            const CHANNEL_B_TOKEN = 'stock-loc-cross-Store-b';
            let targetLocationId: string;

            beforeAll(async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                // Create two isolated channels
                for (const [code, token] of [
                    ['stock-loc-cross-a', CHANNEL_A_TOKEN],
                    ['stock-loc-cross-b', CHANNEL_B_TOKEN],
                ]) {
                    await createStore(adminClient, {
                        code,
                        token,
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.GBP,
                        pricesIncludeTax: true,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    });
                }
                // Create a StockLocation in Store A
                adminClient.setSalesChannelToken(CHANNEL_A_TOKEN);
                const { createStockLocation } = await adminClient.query(testCreateStockLocationDocument, {
                    input: {
                        name: 'Channel-A Location',
                        description: 'Belongs to Store A only',
                    },
                });
                targetLocationId = createStockLocation.id;
            });

            afterAll(() => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('cannot update a StockLocation belonging to another Store', async () => {
                // Store B does not contain this StockLocation; the update must be rejected.
                adminClient.setSalesChannelToken(CHANNEL_B_TOKEN);
                await expect(
                    adminClient.query(testUpdateStockLocationDocument, {
                        input: {
                            id: targetLocationId,
                            name: 'PWNED-BY-CHANNEL-B',
                            description: 'TAMPERED-CROSS-CHANNEL',
                        },
                    }),
                ).rejects.toThrow(/No StockLocation with the id .* could be found/);

                // Verify the original entity in Store A is completely unchanged.
                adminClient.setSalesChannelToken(CHANNEL_A_TOKEN);
                const { stockLocations } = await adminClient.query(testGetStockLocationsListDocument);
                const target = stockLocations.items.find((sl: any) => sl.id === targetLocationId);
                expect(target?.name).toBe('Channel-A Location');
                expect(target?.description).toBe('Belongs to Store A only');
            });
        });

        // Repro for #3324: the MultiChannelStockLocationStrategy caches each StockLocation's
        // channel ids for 7 days. Assigning a StockLocation to a Channel must invalidate that
        // cache entry, otherwise the new channel sees no saleable stock until the entry expires
        // or the server restarts.
        describe('channelId cache invalidation (#3324)', () => {
            const CACHE_TEST_CHANNEL_TOKEN = 'stock-loc-cache-test';
            const CACHE_REMOVAL_CHANNEL_TOKEN = 'stock-loc-cache-removal';
            let cacheTestChannelId: string;
            let cacheTestLocationId: string;

            // The cache delete runs in an async event subscriber, so the shop query is
            // polled with a deadline rather than assuming a fixed delay. Returns the
            // last observed value so a timeout produces a clear assertion failure.
            async function pollShopStockLevel(expected: string, timeoutMs = 10_000): Promise<string> {
                const deadline = Date.now() + timeoutMs;
                let lastSeen = '';
                for (;;) {
                    const { product } = await shopClient.query(getProductWithStockLevelDocument, {
                        id: 'T_1',
                    });
                    lastSeen = product?.variants[0].stockLevel ?? '';
                    if (lastSeen === expected || Date.now() > deadline) {
                        return lastSeen;
                    }
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
            }

            beforeAll(async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { createStockLocation } = await adminClient.query(testCreateStockLocationDocument, {
                    input: {
                        name: 'Cache test location',
                    },
                });
                cacheTestLocationId = createStockLocation.id;
                await adminClient.query(testSetStockLevelInLocationDocument, {
                    input: {
                        id: 'T_1',
                        stockLevels: [
                            {
                                stockLocationId: cacheTestLocationId,
                                stockOnHand: 10,
                            },
                        ],
                    },
                });
                const { storeId: cacheTestStoreId } = await createStore(adminClient, {
                    code: 'cache-test-channel',
                    token: CACHE_TEST_CHANNEL_TOKEN,
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
                cacheTestChannelId = cacheTestStoreId;
                await listProductsInStores(adminClient, ['T_1'], [cacheTestChannelId]);
            });

            afterAll(() => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('saleable stock becomes visible once the StockLocation is assigned to the channel', async () => {
                // Populate the strategy's channelId cache for the location while it is
                // not yet assigned to the new channel
                shopClient.setSalesChannelToken(CACHE_TEST_CHANNEL_TOKEN);
                const before = await shopClient.query(getProductWithStockLevelDocument, { id: 'T_1' });
                expect(before.product?.variants[0].stockLevel).toBe('OUT_OF_STOCK');

                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await assignStockLocationsToStores(adminClient, [cacheTestLocationId], [cacheTestChannelId]);

                expect(await pollShopStockLevel('IN_STOCK')).toBe('IN_STOCK');
            });

            it('saleable stock disappears once the StockLocation is removed from the channel', async () => {
                // Fresh location + channel: this direction needs a cache entry that is
                // first populated after assignment (warm and including the channel),
                // which the fixtures of the assignment test above cannot provide.
                // Ordering constraint: the location's StockLevel row is created only
                // after the channel assignment, because any admin response that
                // resolves variant stock in between (e.g. a product listing)
                // runs the strategy and would seed the cache with the pre-assignment
                // channel list.
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { createStockLocation } = await adminClient.query(testCreateStockLocationDocument, {
                    input: {
                        name: 'Cache removal test location',
                    },
                });
                const removalLocationId = createStockLocation.id;
                const { storeId: removalStoreId } = await createStore(adminClient, {
                    code: 'cache-removal-test-channel',
                    token: CACHE_REMOVAL_CHANNEL_TOKEN,
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
                await listProductsInStores(adminClient, ['T_1'], [removalStoreId]);
                await assignStockLocationsToStores(adminClient, [removalLocationId], [removalStoreId]);
                await adminClient.query(testSetStockLevelInLocationDocument, {
                    input: {
                        id: 'T_1',
                        stockLevels: [
                            {
                                stockLocationId: removalLocationId,
                                stockOnHand: 7,
                            },
                        ],
                    },
                });

                // Warm the cache with the post-assignment channel list
                shopClient.setSalesChannelToken(CACHE_REMOVAL_CHANNEL_TOKEN);
                expect(await pollShopStockLevel('IN_STOCK')).toBe('IN_STOCK');

                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await removeStockLocationsFromStores(adminClient, [removalLocationId], [removalStoreId]);

                // The removal does not touch the location's stock, so a lingering
                // IN_STOCK below could only come from the stale cached membership
                const { productVariant } = await adminClient.query(testGetStockLevelsForVariantDocument, {
                    id: 'T_1',
                });
                expect(
                    productVariant?.stockLevels.find(sl => sl.stockLocationId === removalLocationId)
                        ?.stockOnHand,
                ).toBe(7);

                expect(await pollShopStockLevel('OUT_OF_STOCK')).toBe('OUT_OF_STOCK');
            });
        });
    });

    // A new Store has no StockLocation until one is created in it or assigned to it. The Dashboard
    // sends a stockOnHand of 0 with every new variant, so that records nothing there, while stock
    // which could not be recorded is refused.
    describe('stock without a StockLocation', () => {
        /** The recorded StockLevels of the variant with the SKU, read from the database by its own ids. */
        const stockLevelsOfSku = async (sku: string) => {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const variant = await connection.getRepository(ProductVariant).findOneByOrFail({ sku });
            const levels = await connection
                .getRepository(StockLevel)
                .findBy({ productVariantId: variant.id });
            return levels.map(({ stockLocationId, stockOnHand }) => ({ stockLocationId, stockOnHand }));
        };

        const createProduct = async (name: string, slug: string) => {
            const { createProduct: product } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [{ languageCode: LanguageCode.en, name, slug, description: '' }],
                },
            });
            return product.id;
        };

        // Only the id: a Seller context without a Store reads no price or currency
        const createVariant = (productId: string, sku: string, stockOnHand: number) =>
            adminClient.query(createVariantIdDocument, {
                input: [
                    {
                        productId,
                        sku,
                        optionIds: [],
                        stockOnHand,
                        translations: [{ languageCode: LanguageCode.en, name: sku }],
                    },
                ],
            });

        afterAll(() => {
            adminClient.setSellerHeader(undefined);
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        describe('in a Store which no StockLocation serves', () => {
            const NO_LOCATION_TOKEN = 'no-location-store-token';
            let productId: string;

            beforeAll(async () => {
                await adminClient.asSuperAdmin();
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await createStore(adminClient, { code: 'no-location-store', token: NO_LOCATION_TOKEN });
                adminClient.setSalesChannelToken(NO_LOCATION_TOKEN);
                productId = await createProduct('No Location Product', 'no-location-product');
            });

            it('creates a variant with a stockOnHand of 0, and records no stock', async () => {
                await createVariant(productId, 'NO-LOCATION-0', 0);
                expect(await stockLevelsOfSku('NO-LOCATION-0')).toEqual([]);
            });

            it('refuses a stockOnHand which it cannot record, naming the Store', async () => {
                await expect(createVariant(productId, 'NO-LOCATION-5', 5)).rejects.toThrow(
                    'No StockLocation serves the Store "no-location-store"',
                );
            });

            it('records the stock once a StockLocation serves the Store', async () => {
                await adminClient.query(testCreateStockLocationDocument, {
                    input: { name: 'No Location Store warehouse' },
                });
                const location = await server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(StockLocation)
                    .findOneByOrFail({ name: 'No Location Store warehouse' });
                await createVariant(productId, 'NO-LOCATION-LATER-5', 5);
                expect(await stockLevelsOfSku('NO-LOCATION-LATER-5')).toEqual([
                    { stockLocationId: location.id, stockOnHand: 5 },
                ]);
            });
        });

        describe('in the context of a Seller which has no StockLocation', () => {
            let productId: string;

            beforeAll(async () => {
                await adminClient.asSuperAdmin();
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { createSeller } = await adminClient.query(createSellerDocument, {
                    input: { name: 'No Location Seller' },
                });
                adminClient.setChannelToken(null);
                adminClient.setSellerHeader(createSeller.id);
                productId = await createProduct('No Location Seller Product', 'no-location-seller-product');
            });

            it('creates a variant with a stockOnHand of 0, and records no stock', async () => {
                await createVariant(productId, 'NO-LOCATION-SELLER-0', 0);
                expect(await stockLevelsOfSku('NO-LOCATION-SELLER-0')).toEqual([]);
            });

            it('refuses a stockOnHand which it cannot record', async () => {
                await expect(createVariant(productId, 'NO-LOCATION-SELLER-5', 5)).rejects.toThrow(
                    'The Seller has no StockLocation',
                );
            });
        });
    });
});
