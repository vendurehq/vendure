/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    OwnerKind,
    Permission,
    SortOrder,
    AssortmentMode,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    CollectionStore,
    EventBus,
    Listing,
    ListingStatus,
    ProductStore,
    ProductStoreEvent,
    TransactionalConnection,
} from '@vendure/core';
import {
    createStore as createStoreHelper,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createCollectionDocument,
    createProductDocument,
    createRoleDocument,
    deleteProductVariantDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import {
    createListingDocument,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
} from './utils/marketplace-fixture';
import { sellerScope, storeScope } from './utils/role-scope';

const listingsWithVariantDocument = graphql(`
    query StoreListingWithVariant($options: ListingListOptions) {
        listings(options: $options) {
            items {
                id
                productVariantId
                productVariant {
                    id
                    name
                    sku
                }
            }
        }
    }
`);

const productStoreListingsDocument = graphql(`
    query StoreListingProductListings($productId: ID!, $options: StoreListOptions) {
        productStoreListings(productId: $productId, options: $options) {
            totalItems
            items {
                productId
                store {
                    id
                    code
                    globalCatalog
                }
                storeId
                storeCode
                status
                implicit
                variants {
                    listed
                    paused
                    notListed
                }
                pendingSellerListings
            }
        }
    }
`);

const variantStoreListingsDocument = graphql(`
    query StoreListingVariantListings($productVariantId: ID!, $options: StoreListOptions) {
        productVariantStoreListings(productVariantId: $productVariantId, options: $options) {
            totalItems
            items {
                productVariantId
                storeCode
                status
                implicit
                sellerListings {
                    sellerId
                    status
                }
            }
        }
    }
`);

const setProductsStoreListingDocument = graphql(`
    mutation StoreListingSetProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
            storeCode
            status
            implicit
            variants {
                listed
                paused
                notListed
            }
        }
    }
`);

const setVariantsStoreListingDocument = graphql(`
    mutation StoreListingSetVariants($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
            storeCode
            status
        }
    }
`);

const setCollectionsStoreListingDocument = graphql(`
    mutation StoreListingSetCollections($input: SetCollectionsStoreListingInput!) {
        setCollectionsStoreListing(input: $input) {
            id
        }
    }
`);

const assignStockLocationsDocument = graphql(`
    mutation StoreListingAssignStockLocations($input: StockLocationsToStoresInput!) {
        assignStockLocationsToStores(input: $input) {
            id
        }
    }
`);

const removeStockLocationsDocument = graphql(`
    mutation StoreListingRemoveStockLocations($input: StockLocationsToStoresInput!) {
        removeStockLocationsFromStores(input: $input) {
            id
        }
    }
`);

const productStoreIdsDocument = graphql(`
    query StoreListingProductStoreIds($id: ID!) {
        product(id: $id) {
            id
            storeIds
            variants {
                id
                storeIds
            }
        }
    }
`);

const setGlobalCatalogDocument = graphql(`
    mutation StoreListingSetGlobalCatalog($id: ID!, $globalCatalog: AssortmentMode!) {
        updateStore(input: { id: $id, globalCatalog: $globalCatalog }) {
            id
        }
    }
`);

// The shared document reads the currency, which a Seller or global context has none of
const createVariantsWithoutCurrencyDocument = graphql(`
    mutation StoreListingCreateVariantsWithoutCurrency($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`);

const collectionStoreListingStatusDocument = graphql(`
    query CollectionStoreListingStatus($id: ID!) {
        collection(id: $id) {
            id
            storeListingStatus
        }
    }
`);

const shopCollectionDocument = shopGraphql(`
    query ShopCollection($id: ID!) {
        collection(id: $id) {
            id
        }
    }
`);

const FORBIDDEN = 'You are not currently authorized to perform this action';

describe('Store listing API', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const productEvents: ProductStoreEvent[] = [];
    const storeAdmin = { emailAddress: 'selected-admin@test.com', password: 'test' };
    // T_1 (Laptop) has four variants. Both are global Products.
    const productId = 'T_1';
    const variantIds = ['T_1', 'T_2', 'T_3', 'T_4'];
    let selectedStoreId: string;
    let allStoreId: string;
    let marketplace: MarketplaceFixture;

    const numericId = (id: string) => Number(id.replace('T_', ''));

    // How the ONLY Store lists the Collection, as its Admin API and its Shop API see it
    async function collectionInSelectedStore(id: string) {
        adminClient.setStoreHeader(selectedStoreId);
        try {
            const { collection } = await adminClient.query(collectionStoreListingStatusDocument, { id });
            shopClient.setSalesChannelToken('listing-selected');
            const { collection: shopCollection } = await shopClient.query(shopCollectionDocument, { id });
            return { status: collection?.storeListingStatus, inShop: shopCollection != null };
        } finally {
            adminClient.setStoreHeader(undefined);
        }
    }

    function repository<T extends object>(entity: new (...args: any[]) => T) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function createStore(code: string) {
        const { storeId } = await createStoreHelper(adminClient, {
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

    async function listingsByCode(options?: { storeCode?: string; skip?: number; take?: number }) {
        const { storeCode, ...page } = options ?? {};
        const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
            productId,
            options: { ...page, filter: storeCode ? { code: { contains: storeCode } } : undefined },
        });
        return new Map(productStoreListings.items.map(item => [item.storeCode, item]));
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
        selectedStoreId = await createStore('listing-selected');
        allStoreId = await createStore('listing-all');
        await adminClient.query(setGlobalCatalogDocument, {
            id: allStoreId,
            globalCatalog: AssortmentMode.ALL_EXCEPT,
        });

        // An administrator of the ONLY Store only, with a Role that Store owns
        adminClient.setSalesChannelToken('listing-selected');
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'listing-selected-editor',
                description: 'Catalog editor of one Store',
                permissions: [Permission.ReadCatalog, Permission.UpdateCatalog],
            },
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...storeAdmin,
                firstName: 'Selma',
                lastName: 'Selected',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(selectedStoreId) }],
            },
        });
        marketplace = await setUpMarketplace(adminClient);
        // The tests read in a global context unless they name a Store
        adminClient.setSalesChannelToken(null);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('reading', () => {
        it('a global context reads every Store, with the implicit listings of an ALL_EXCEPT Store', async () => {
            const rows = await listingsByCode();
            expect(rows.get('listing-all')).toEqual({
                productId,
                store: { id: allStoreId, code: 'listing-all', globalCatalog: AssortmentMode.ALL_EXCEPT },
                storeId: allStoreId,
                storeCode: 'listing-all',
                status: StoreListingStatus.LISTED,
                implicit: true,
                variants: { listed: 4, paused: 0, notListed: 0 },
                pendingSellerListings: 0,
            });
            expect(rows.get('listing-selected')).toMatchObject({
                status: StoreListingStatus.NOT_LISTED,
                implicit: false,
                variants: { listed: 0, paused: 0, notListed: 4 },
            });
            // No row was written to read it
            expect(
                await repository(ProductStore).countBy({ productId: 1, storeId: numericId(allStoreId) }),
            ).toBe(0);
        });

        it('a variant reads the same way', async () => {
            const { productVariantStoreListings } = await adminClient.query(variantStoreListingsDocument, {
                productVariantId: variantIds[0],
                options: { filter: { code: { contains: 'listing-' } } },
            });
            expect(productVariantStoreListings.totalItems).toBe(2);
            expect(productVariantStoreListings.items).toEqual([
                {
                    productVariantId: variantIds[0],
                    storeCode: 'listing-all',
                    status: StoreListingStatus.LISTED,
                    implicit: true,
                    sellerListings: [],
                },
                {
                    productVariantId: variantIds[0],
                    storeCode: 'listing-selected',
                    status: StoreListingStatus.NOT_LISTED,
                    implicit: false,
                    sellerListings: [],
                },
            ]);
        });

        it('a Store context reads only its own Store', async () => {
            adminClient.setSalesChannelToken('listing-all');
            try {
                const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                    productId,
                });
                expect(productStoreListings.totalItems).toBe(1);
                expect(productStoreListings.items.map(i => i.storeCode)).toEqual(['listing-all']);
            } finally {
                adminClient.setSalesChannelToken(null);
            }
        });

        it("lists the Sellers' Listings, and counts those waiting for approval", async () => {
            const { kettle, acme, outlet, megaMart } = marketplace;
            await adminClient.query(createListingDocument, {
                input: { productVariantId: kettle.variantId, storeId: outlet.id, sellerId: acme.id },
            });
            const { productVariantStoreListings } = await adminClient.query(variantStoreListingsDocument, {
                productVariantId: kettle.variantId,
                options: { filter: { code: { contains: 'megamart' } } },
            });
            expect(productVariantStoreListings.items[0].sellerListings).toEqual([
                { sellerId: acme.id, status: ListingStatus.LISTED },
                { sellerId: marketplace.bolt.id, status: ListingStatus.LISTED },
            ]);
            const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                productId: kettle.productId,
            });
            const byId = new Map(productStoreListings.items.map(i => [i.storeId, i]));
            expect(byId.get(outlet.id)?.pendingSellerListings).toBe(1);
            expect(byId.get(megaMart.id)).toMatchObject({
                status: StoreListingStatus.LISTED,
                pendingSellerListings: 0,
            });
        });
    });

    describe('in a Seller context', () => {
        let sellerProductId: string;
        let sellerVariantId: string;

        beforeAll(async () => {
            const { acme, megaMart, outlet } = marketplace;
            // The Seller's own Product is created in a Seller context
            adminClient.setSellerHeader(acme.id);
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Acme mug',
                            slug: 'acme-mug',
                            description: '',
                        },
                    ],
                },
            });
            sellerProductId = createProduct.id;
            const { createProductVariants } = await adminClient.query(createVariantsWithoutCurrencyDocument, {
                input: [
                    {
                        productId: sellerProductId,
                        sku: 'ACME-MUG',
                        translations: [{ languageCode: LanguageCode.en, name: 'Acme mug' }],
                    },
                ],
            });
            const productVariantId = createProductVariants[0]!.id;
            sellerVariantId = productVariantId;
            adminClient.setSellerHeader(undefined);
            for (const store of [megaMart, outlet]) {
                const { createListing } = await adminClient.query(createListingDocument, {
                    input: { productVariantId, storeId: store.id, sellerId: acme.id },
                });
                if (store === megaMart) {
                    await adminClient.query(setListingStatusDocument, {
                        id: createListing.id,
                        status: ListingStatus.LISTED,
                    });
                }
            }
        });

        afterAll(() => {
            adminClient.setSellerHeader(undefined);
            adminClient.setStoreHeader(undefined);
            adminClient.setSalesChannelToken(null);
        });

        it("reads the Stores of the Seller's Listings without a Store, in any status", async () => {
            const { acme, megaMart, outlet } = marketplace;
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(acme.id);
            const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                productId: sellerProductId,
            });
            expect(productStoreListings.totalItems).toBe(2);
            expect(productStoreListings.items.map(i => [i.storeId, i.pendingSellerListings])).toEqual([
                [megaMart.id, 0],
                [outlet.id, 1],
            ]);
            const page = await adminClient.query(productStoreListingsDocument, {
                productId: sellerProductId,
                options: { filter: { code: { contains: 'OUT' } } },
            });
            expect(page.productStoreListings.items.map(i => i.storeId)).toEqual([outlet.id]);
        });

        it('reads only its Store in a Store', async () => {
            const { acme, megaMart } = marketplace;
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(acme.id);
            adminClient.setStoreHeader(megaMart.id);
            const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                productId: sellerProductId,
            });
            expect(productStoreListings.items.map(i => i.storeId)).toEqual([megaMart.id]);
        });

        it('reads no Store of another Seller', async () => {
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(marketplace.bolt.id);
            adminClient.setStoreHeader(undefined);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(productStoreListingsDocument, {
                        productId: sellerProductId,
                    }),
                'No Product with the id',
            )();
        });

        it('creates a PENDING Listing in a Store without a Store header', async () => {
            const { acme, bolt } = marketplace;
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(acme.id);
            adminClient.setStoreHeader(undefined);
            const { createListing } = await adminClient.query(createListingDocument, {
                input: {
                    productVariantId: sellerVariantId,
                    storeId: selectedStoreId,
                    sellerId: acme.id,
                },
            });
            expect(createListing.status).toBe(ListingStatus.PENDING);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createListingDocument, {
                        input: {
                            productVariantId: sellerVariantId,
                            storeId: allStoreId,
                            sellerId: bolt.id,
                        },
                    }),
                'You are not currently authorized to perform this action',
            )();
        });

        it('forbids a non-SuperAdmin Seller-only admin from listing or reading a Store-owned private variant', async () => {
            const { acme, bolt } = marketplace;
            adminClient.setSellerHeader(undefined);
            adminClient.setStoreHeader(undefined);
            adminClient.setSalesChannelToken(null);

            const { createProduct: storeProduct } = await adminClient.query(createProductDocument, {
                input: {
                    owner: { kind: OwnerKind.STORE, storeId: selectedStoreId },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Private Store Secret',
                            slug: 'private-store-secret',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants: storeVariants } = await adminClient.query(
                createVariantsWithoutCurrencyDocument,
                {
                    input: [
                        {
                            productId: storeProduct.id,
                            sku: 'PRIVATE-STORE-1',
                            translations: [{ languageCode: LanguageCode.en, name: 'Private Store Secret' }],
                        },
                        {
                            productId: storeProduct.id,
                            sku: 'PRIVATE-STORE-2',
                            translations: [{ languageCode: LanguageCode.en, name: 'Private Store Secret 2' }],
                        },
                    ],
                },
            );
            const privateVariantId1 = storeVariants[0]!.id;
            const privateVariantId2 = storeVariants[1]!.id;

            // Even if a Listing for the Store-owned variant already exists (e.g. created by the Store),
            // the Seller-only admin must not be able to read the private Store-owned variant through it.
            await adminClient.query(createListingDocument, {
                input: {
                    productVariantId: privateVariantId2,
                    storeId: selectedStoreId,
                    sellerId: acme.id,
                },
            });

            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'acme-seller-only',
                    description: 'Acme seller only',
                    permissions: [Permission.ReadCatalog, Permission.ReadProduct, Permission.CreateListing],
                },
            });
            const email = 'acme-seller-only@test.com';
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Acme',
                    lastName: 'Seller',
                    emailAddress: email,
                    password: 'secret',
                    roleAssignments: [{ roleId: createRole.id, scope: sellerScope(acme.id) }],
                },
            });

            try {
                await adminClient.asUserWithCredentials(email, 'secret');
                adminClient.setSalesChannelToken(null);
                adminClient.setSellerHeader(acme.id);
                adminClient.setStoreHeader(undefined);

                // Cannot create a Listing on another Store's private Store-owned variant
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(createListingDocument, {
                            input: {
                                productVariantId: privateVariantId1,
                                storeId: selectedStoreId,
                                sellerId: acme.id,
                            },
                        }),
                    'belongs to another Store or Seller',
                )();

                // Cannot probe another Seller's ID or arbitrary Store IDs
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(createListingDocument, {
                            input: {
                                productVariantId: privateVariantId1,
                                storeId: 'T_999999',
                                sellerId: bolt.id,
                            },
                        }),
                    'You are not currently authorized to perform this action',
                )();

                // Reading Listings returns null for the Store-owned private variant, while resolving
                // the Seller's own variant cleanly.
                const { listings } = await adminClient.query(listingsWithVariantDocument, {
                    options: { take: 20 },
                });
                const privateListing = listings.items.find(l => l.productVariantId === privateVariantId2);
                const ownListing = listings.items.find(l => l.productVariantId === sellerVariantId);
                expect(privateListing).toBeDefined();
                expect(privateListing?.productVariant).toBeNull();
                expect(ownListing?.productVariant?.sku).toBe('ACME-MUG');
            } finally {
                adminClient.setSellerHeader(undefined);
                adminClient.setStoreHeader(undefined);
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();
            }
        });

        it('forbids a Seller-only admin with a LISTED Listing in selectedStore from listing its private Store-owned variant with the Store header', async () => {
            const { acme } = marketplace;
            adminClient.setSellerHeader(undefined);
            adminClient.setStoreHeader(undefined);
            adminClient.setSalesChannelToken(null);

            // Approve Acme's own Listing in selectedStore so RequestContextService allows setStoreHeader(selectedStoreId)
            const ownListingRow = await repository(Listing).findOneByOrFail({
                productVariantId: numericId(sellerVariantId),
                storeId: numericId(selectedStoreId),
                sellerId: numericId(acme.id),
            });
            await adminClient.query(setListingStatusDocument, {
                id: `T_${ownListingRow.id}`,
                status: ListingStatus.LISTED,
            });

            const { createProduct: storeProduct } = await adminClient.query(createProductDocument, {
                input: {
                    owner: { kind: OwnerKind.STORE, storeId: selectedStoreId },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Private Store Secret With Header',
                            slug: 'private-store-secret-with-header',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants: storeVariants } = await adminClient.query(
                createVariantsWithoutCurrencyDocument,
                {
                    input: [
                        {
                            productId: storeProduct.id,
                            sku: 'PRIVATE-STORE-3',
                            translations: [
                                { languageCode: LanguageCode.en, name: 'Private Store Secret With Header' },
                            ],
                        },
                    ],
                },
            );
            const privateVariantId3 = storeVariants[0]!.id;

            // Also verify soft-deleted scoped variants resolve to null on Listing.productVariant
            const { createProduct: globalProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Soft Deleted Listed Global',
                            slug: 'soft-deleted-listed-global',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants: globalVariants } = await adminClient.query(
                createVariantsWithoutCurrencyDocument,
                {
                    input: [
                        {
                            productId: globalProduct.id,
                            sku: 'SOFT-DELETED-GLOBAL-1',
                            translations: [
                                { languageCode: LanguageCode.en, name: 'Soft Deleted Listed Global' },
                            ],
                        },
                    ],
                },
            );
            const deletedGlobalVariantId = globalVariants[0]!.id;
            await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [globalProduct.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            await adminClient.query(createListingDocument, {
                input: {
                    productVariantId: deletedGlobalVariantId,
                    storeId: selectedStoreId,
                    sellerId: acme.id,
                },
            });
            await adminClient.query(deleteProductVariantDocument, { id: deletedGlobalVariantId });

            try {
                await adminClient.asUserWithCredentials('acme-seller-only@test.com', 'secret');
                adminClient.setSalesChannelToken(null);
                adminClient.setSellerHeader(acme.id);

                // Store without a LISTED Listing rejects the Store header with ForbiddenError
                adminClient.setStoreHeader(allStoreId);
                await assertThrowsWithMessage(
                    () => adminClient.query(listingsWithVariantDocument, { options: { take: 10 } }),
                    FORBIDDEN,
                )();

                // Store with a LISTED Listing accepts the Store header (ctx.store is populated)
                adminClient.setStoreHeader(selectedStoreId);
                const { listings } = await adminClient.query(listingsWithVariantDocument, {
                    options: { take: 50 },
                });
                const ownListing = listings.items.find(l => l.productVariantId === sellerVariantId);
                expect(ownListing?.productVariant?.sku).toBe('ACME-MUG');
                const deletedListing = listings.items.find(
                    l => l.productVariantId === deletedGlobalVariantId,
                );
                expect(deletedListing).toBeDefined();
                expect(deletedListing?.productVariant).toBeNull();

                // Even with ctx.store populated via Store header, Seller cannot create a Listing on
                // selectedStore's private Store-owned variant (explicit storeId or defaulted from ctx.store)
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(createListingDocument, {
                            input: {
                                productVariantId: privateVariantId3,
                                storeId: selectedStoreId,
                                sellerId: acme.id,
                            },
                        }),
                    'belongs to another Store or Seller',
                )();
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(createListingDocument, {
                            input: {
                                productVariantId: privateVariantId3,
                                sellerId: acme.id,
                            },
                        }),
                    'belongs to another Store or Seller',
                )();

                // Nor on a soft-deleted variant
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(createListingDocument, {
                            input: {
                                productVariantId: deletedGlobalVariantId,
                                storeId: selectedStoreId,
                                sellerId: acme.id,
                            },
                        }),
                    'No ProductVariant with the id',
                )();
            } finally {
                adminClient.setSellerHeader(undefined);
                adminClient.setStoreHeader(undefined);
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();
            }
        });
    });

    describe('writing', () => {
        it('pausing in an ALL_EXCEPT Store writes one row, and resuming puts it back on sale', async () => {
            productEvents.length = 0;
            const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                input: { productIds: [productId], storeIds: [allStoreId], status: StoreListingStatus.PAUSED },
            });
            expect(setProductsStoreListing).toEqual([
                {
                    productId,
                    storeCode: 'listing-all',
                    status: StoreListingStatus.PAUSED,
                    implicit: true,
                    variants: { listed: 4, paused: 0, notListed: 0 },
                },
            ]);
            const storeId = numericId(allStoreId);
            expect(await repository(ProductStore).findBy({ productId: 1, storeId })).toEqual([
                expect.objectContaining({ enabled: false }),
            ]);
            expect(await repository(Listing).countBy({ productVariantId: 1, storeId })).toBe(0);
            await vi.waitFor(() => expect(productEvents.length).toBe(1));
            expect(productEvents[0].status).toEqual({
                before: StoreListingStatus.LISTED,
                after: StoreListingStatus.PAUSED,
            });

            const { setProductsStoreListing: resumed } = await adminClient.query(
                setProductsStoreListingDocument,
                {
                    input: {
                        productIds: [productId],
                        storeIds: [allStoreId],
                        status: StoreListingStatus.LISTED,
                    },
                },
            );
            expect(resumed[0].status).toBe(StoreListingStatus.LISTED);
            expect(await repository(ProductStore).countBy({ productId: 1, storeId })).toBe(1);
        });

        it('lists a Product and its variants in an ONLY Store', async () => {
            const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [productId],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            expect(setProductsStoreListing).toEqual([
                {
                    productId,
                    storeCode: 'listing-selected',
                    status: StoreListingStatus.LISTED,
                    implicit: false,
                    variants: { listed: 4, paused: 0, notListed: 0 },
                },
            ]);
            const { product } = await adminClient.query(productStoreIdsDocument, { id: productId });
            expect(product?.storeIds).toEqual(expect.arrayContaining([selectedStoreId, allStoreId]));
            expect(product?.variants.every(v => v.storeIds.includes(selectedStoreId))).toBe(true);
        });

        it('pauses one variant in the Store', async () => {
            const { setProductVariantsStoreListing } = await adminClient.query(
                setVariantsStoreListingDocument,
                {
                    input: {
                        productVariantIds: [variantIds[0]],
                        storeIds: [selectedStoreId],
                        status: StoreListingStatus.PAUSED,
                    },
                },
            );
            expect(setProductVariantsStoreListing).toEqual([
                {
                    productVariantId: variantIds[0],
                    storeCode: 'listing-selected',
                    status: StoreListingStatus.PAUSED,
                },
            ]);
            const rows = await listingsByCode({ storeCode: 'listing-selected' });
            expect(rows.get('listing-selected')?.variants).toEqual({ listed: 3, paused: 1, notListed: 0 });
        });

        it('unlisting removes a Product from an ONLY Store', async () => {
            const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [productId],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
            expect(setProductsStoreListing[0]).toMatchObject({
                status: StoreListingStatus.NOT_LISTED,
                variants: { listed: 0, paused: 0, notListed: 4 },
            });
            const { product } = await adminClient.query(productStoreIdsDocument, { id: productId });
            expect(product?.storeIds).not.toContain(selectedStoreId);
        });

        it('unlisting in an ALL_EXCEPT Store pauses the Product, which stays in the Store', async () => {
            const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [productId],
                    storeIds: [allStoreId],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
            expect(setProductsStoreListing[0]).toMatchObject({
                status: StoreListingStatus.PAUSED,
                implicit: true,
            });
            await adminClient.query(setProductsStoreListingDocument, {
                input: { productIds: [productId], storeIds: [allStoreId], status: StoreListingStatus.LISTED },
            });
        });

        it('lists, pauses and unlists Collections in a Store', async () => {
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [],
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Listed', slug: 'listed', description: '' },
                    ],
                },
            });
            const collectionId = numericId(createCollection.id);
            const storeId = numericId(selectedStoreId);
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            expect(await repository(CollectionStore).findBy({ collectionId, storeId })).toEqual([
                expect.objectContaining({ enabled: true }),
            ]);
            expect(await collectionInSelectedStore(createCollection.id)).toEqual({
                status: StoreListingStatus.LISTED,
                inShop: true,
            });
            // A paused Collection keeps its row in the Store, hidden
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.PAUSED,
                },
            });
            expect(await repository(CollectionStore).findBy({ collectionId, storeId })).toEqual([
                expect.objectContaining({ enabled: false }),
            ]);
            expect(await collectionInSelectedStore(createCollection.id)).toEqual({
                status: StoreListingStatus.PAUSED,
                inShop: false,
            });
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            expect(await repository(CollectionStore).findBy({ collectionId, storeId })).toEqual([
                expect.objectContaining({ enabled: true }),
            ]);
            expect(await collectionInSelectedStore(createCollection.id)).toEqual({
                status: StoreListingStatus.LISTED,
                inShop: true,
            });
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
            expect(await repository(CollectionStore).countBy({ collectionId, storeId })).toBe(0);
            // Out of the Store, the Store's Admin API does not find it either
            expect(await collectionInSelectedStore(createCollection.id)).toEqual({
                status: undefined,
                inShop: false,
            });
            // Pausing a Collection which is not in the Store adds it, hidden
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.PAUSED,
                },
            });
            expect(await repository(CollectionStore).findBy({ collectionId, storeId })).toEqual([
                expect.objectContaining({ enabled: false }),
            ]);
            expect(await collectionInSelectedStore(createCollection.id)).toEqual({
                status: StoreListingStatus.PAUSED,
                inShop: false,
            });
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
        });

        // The default Store is an ordinary Store: the Store listing API unlists from it too. It
        // lists the whole global catalog (ALL_EXCEPT), so unlisting pauses, as in any ALL_EXCEPT Store.
        it('unlists Products, variants and Collections in the default Store', async () => {
            const defaultStoreId = 'T_1';
            const storeId = numericId(defaultStoreId);
            const { product } = await adminClient.query(productStoreIdsDocument, { id: 'T_3' });
            const variantId = product?.variants[0]?.id as string;

            const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: ['T_2'],
                    storeIds: [defaultStoreId],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
            expect(setProductsStoreListing.map(row => [row.productId, row.status, row.implicit])).toEqual([
                ['T_2', StoreListingStatus.PAUSED, true],
            ]);
            expect(await repository(ProductStore).findBy({ productId: 2, storeId })).toEqual([
                expect.objectContaining({ enabled: false }),
            ]);

            const { setProductVariantsStoreListing } = await adminClient.query(
                setVariantsStoreListingDocument,
                {
                    input: {
                        productVariantIds: [variantId],
                        storeIds: [defaultStoreId],
                        status: StoreListingStatus.NOT_LISTED,
                    },
                },
            );
            expect(setProductVariantsStoreListing.map(row => [row.productVariantId, row.status])).toEqual([
                [variantId, StoreListingStatus.PAUSED],
            ]);

            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Default',
                            slug: 'default-unlisted',
                            description: '',
                        },
                    ],
                },
            });
            const collectionId = numericId(createCollection.id);
            await adminClient.query(setCollectionsStoreListingDocument, {
                input: {
                    collectionIds: [createCollection.id],
                    storeIds: [defaultStoreId],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
            expect(await repository(CollectionStore).findBy({ collectionId, storeId })).toEqual([
                expect.objectContaining({ enabled: false }),
            ]);

            await adminClient.query(setProductsStoreListingDocument, {
                input: { productIds: ['T_2'], storeIds: [defaultStoreId], status: StoreListingStatus.LISTED },
            });
            await adminClient.query(setVariantsStoreListingDocument, {
                input: {
                    productVariantIds: [variantId],
                    storeIds: [defaultStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
        });

        it('assigns StockLocations to Stores and removes them', async () => {
            const stockLocationsDocument = graphql(`
                query StoreListingStockLocations {
                    stockLocations {
                        items {
                            id
                        }
                    }
                }
            `);
            // A Store reads the StockLocations it owns or has been assigned
            const seenIn = async (token: string) => {
                adminClient.setSalesChannelToken(token);
                const { stockLocations } = await adminClient.query(stockLocationsDocument);
                adminClient.setSalesChannelToken(null);
                return stockLocations.items.some(l => l.id === 'T_1');
            };
            expect(await seenIn('listing-selected')).toBe(false);
            const { assignStockLocationsToStores } = await adminClient.query(assignStockLocationsDocument, {
                input: { stockLocationIds: ['T_1'], storeIds: [selectedStoreId, allStoreId] },
            });
            expect(assignStockLocationsToStores.map(l => l.id)).toEqual(['T_1']);
            expect(await seenIn('listing-selected')).toBe(true);
            expect(await seenIn('listing-all')).toBe(true);
            await adminClient.query(removeStockLocationsDocument, {
                input: { stockLocationIds: ['T_1'], storeIds: [selectedStoreId] },
            });
            expect(await seenIn('listing-selected')).toBe(false);
            expect(await seenIn('listing-all')).toBe(true);
        });
    });

    describe('a Store administrator', () => {
        // An ONLY Store which does not have the Product
        let otherStoreId: string;

        beforeAll(async () => {
            otherStoreId = await createStore('listing-other');
            await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [productId],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            adminClient.setSalesChannelToken('listing-selected');
            await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
        });

        afterAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        it('pauses and resumes a Product in their own Store', async () => {
            const setStatus = async (status: StoreListingStatus) => {
                const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                    input: { productIds: [productId], storeIds: [selectedStoreId], status },
                });
                return setProductsStoreListing.map(r => r.status);
            };
            expect(await setStatus(StoreListingStatus.PAUSED)).toEqual([StoreListingStatus.PAUSED]);
            expect(await setStatus(StoreListingStatus.LISTED)).toEqual([StoreListingStatus.LISTED]);
        });

        // The Products must be visible in the context's Store
        it('ignores a Product which their Store does not have', async () => {
            const { setProductsStoreListing } = await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: ['T_2'],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            expect(setProductsStoreListing).toEqual([]);
        });

        it(
            "can't list in another Store",
            assertThrowsWithMessage(
                () =>
                    adminClient.query(setProductsStoreListingDocument, {
                        input: {
                            productIds: [productId],
                            storeIds: [allStoreId],
                            status: StoreListingStatus.PAUSED,
                        },
                    }),
                FORBIDDEN,
            ),
        );

        // Unlisting what a Store does not have writes nothing, but must still be refused
        it(
            "can't unlist in another Store which does not have the Product",
            assertThrowsWithMessage(
                () =>
                    adminClient.query(setProductsStoreListingDocument, {
                        input: {
                            productIds: [productId],
                            storeIds: [otherStoreId],
                            status: StoreListingStatus.NOT_LISTED,
                        },
                    }),
                FORBIDDEN,
            ),
        );

        it(
            "can't unlist a variant in another Store which does not have it",
            assertThrowsWithMessage(
                () =>
                    adminClient.query(setVariantsStoreListingDocument, {
                        input: {
                            productVariantIds: [variantIds[0]],
                            storeIds: [otherStoreId],
                            status: StoreListingStatus.NOT_LISTED,
                        },
                    }),
                FORBIDDEN,
            ),
        );

        // Their Role has UpdateCatalog, but unlisting a Collection needs DeleteCatalog
        it(
            "can't unlist a Collection in their own Store without a Delete permission",
            assertThrowsWithMessage(
                () =>
                    adminClient.query(setCollectionsStoreListingDocument, {
                        input: {
                            collectionIds: ['T_2'],
                            storeIds: [selectedStoreId],
                            status: StoreListingStatus.NOT_LISTED,
                        },
                    }),
                FORBIDDEN,
            ),
        );

        it(
            "can't pause a variant in another Store",
            assertThrowsWithMessage(
                () =>
                    adminClient.query(setVariantsStoreListingDocument, {
                        input: {
                            productVariantIds: [variantIds[0]],
                            storeIds: [allStoreId],
                            status: StoreListingStatus.PAUSED,
                        },
                    }),
                FORBIDDEN,
            ),
        );
    });

    // A variant follows the permissions of its Product: UpdateProduct is enough to list it, as it is
    // for the Product
    describe('a Store product editor', () => {
        const productEditor = { emailAddress: 'selected-product-editor@test.com', password: 'test' };

        beforeAll(async () => {
            adminClient.setSalesChannelToken('listing-selected');
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'listing-selected-product-editor',
                    description: 'Product editor of one Store',
                    permissions: [Permission.ReadProduct, Permission.UpdateProduct],
                },
            });
            adminClient.setSalesChannelToken(null);
            await adminClient.query(createAdministratorDocument, {
                input: {
                    ...productEditor,
                    firstName: 'Pat',
                    lastName: 'Product',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(selectedStoreId) }],
                },
            });
            await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [productId],
                    storeIds: [selectedStoreId],
                    status: StoreListingStatus.LISTED,
                },
            });
            adminClient.setSalesChannelToken('listing-selected');
            await adminClient.asUserWithCredentials(productEditor.emailAddress, productEditor.password);
        });

        afterAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        it('pauses and resumes a variant in their own Store', async () => {
            const setStatus = async (status: StoreListingStatus) => {
                const { setProductVariantsStoreListing } = await adminClient.query(
                    setVariantsStoreListingDocument,
                    { input: { productVariantIds: [variantIds[0]], storeIds: [selectedStoreId], status } },
                );
                return setProductVariantsStoreListing.map(r => r.status);
            };
            expect(await setStatus(StoreListingStatus.PAUSED)).toEqual([StoreListingStatus.PAUSED]);
            expect(await setStatus(StoreListingStatus.LISTED)).toEqual([StoreListingStatus.LISTED]);
        });
    });

    describe('paging', () => {
        beforeAll(async () => {
            for (let i = 0; i < 46; i++) {
                await createStore(`page-${String(i).padStart(2, '0')}`);
            }
        }, TEST_SETUP_TIMEOUT_MS);

        it('pages the Stores by code', async () => {
            const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                productId,
                options: { filter: { code: { contains: 'page-' } }, skip: 3, take: 3 },
            });
            expect(productStoreListings.totalItems).toBe(46);
            expect(productStoreListings.items.map(i => i.storeCode)).toEqual([
                'page-03',
                'page-04',
                'page-05',
            ]);
        });

        it('matches the Store code without case', async () => {
            const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                productId,
                options: { filter: { code: { contains: 'PAGE-' } } },
            });
            expect(productStoreListings.totalItems).toBe(46);
        });

        it('sorts the Stores as the options say', async () => {
            const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                productId,
                options: { filter: { code: { contains: 'page-' } }, sort: { code: SortOrder.DESC }, take: 2 },
            });
            expect(productStoreListings.items.map(i => i.storeCode)).toEqual(['page-45', 'page-44']);
        });

        it('reads a page of 50 Stores with as many queries as a page of 5', async () => {
            const logQuery = vi.spyOn(
                server.app.get(TransactionalConnection).rawConnection.logger,
                'logQuery',
            );
            try {
                const countQueries = async (take: number) => {
                    logQuery.mockClear();
                    const { productStoreListings } = await adminClient.query(productStoreListingsDocument, {
                        productId,
                        options: { take },
                    });
                    expect(productStoreListings.items.length).toBe(take);
                    return logQuery.mock.calls.length;
                };
                const small = await countQueries(5);
                const large = await countQueries(50);
                expect(large).toBe(small);
            } finally {
                logQuery.mockRestore();
            }
        });
    });
});
