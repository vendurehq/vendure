import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { LanguageCode, OwnerKind, StoreListingStatus } from '@vendure/common/lib/generated-types';
import {
    CollectionStore,
    DefaultJobQueuePlugin,
    Facet,
    FacetValue,
    DefaultSearchPlugin,
    mergeConfig,
    SearchItem,
    SearchPrice,
    StockLevel,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'node:path';
import { EntityTarget, ObjectLiteral } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { reindexDocument } from '../graphql/admin-definitions';
import { graphql } from '../graphql/graphql-admin';
import { graphql as shopGraphql } from '../graphql/graphql-shop';
import {
    createCollectionDocument,
    createFacetDocument,
    createProductDocument,
    createProductVariantsDocument,
    updateProductDocument,
} from '../graphql/shared-definitions';
import { awaitRunningJobs } from '../utils/await-running-jobs';
import { MARKETPLACE_PRICES, MarketplaceFixture, setUpMarketplace } from '../utils/marketplace-fixture';

const setProductsStoreListingDocument = graphql(`
    mutation StoresSetProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const adminSearchDocument = graphql(`
    query StoresAdminSearch($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                productName
                storeIds
            }
        }
    }
`);

const adminSearchWithIdsDocument = graphql(`
    query StoresAdminSearchWithIds($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                productName
                storeIds
                collectionIds
                facetIds
                facetValueIds
            }
            collections {
                collection {
                    id
                }
                count
            }
            facetValues {
                facetValue {
                    id
                }
                count
            }
        }
    }
`);

const shopSearchDocument = shopGraphql(`
    query StoresShopSearch($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                productName
                currencyCode
                priceWithTax {
                    ... on SinglePrice {
                        value
                    }
                }
                offerPriceRangeWithTax {
                    min
                    max
                }
                purchasable {
                    isPurchasable
                    reason
                }
            }
            prices {
                rangeWithTax {
                    min
                    max
                }
            }
        }
    }
`);

const shopSearchWithIdsDocument = shopGraphql(`
    query StoresShopSearchWithIds($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                productName
                collectionIds
                facetIds
                facetValueIds
            }
            collections {
                collection {
                    id
                }
                count
            }
            facetValues {
                facetValue {
                    id
                }
                count
            }
        }
    }
`);

const pendingSearchIndexUpdatesDocument = graphql(`
    query StoresPendingSearchIndexUpdates {
        pendingSearchIndexUpdates
    }
`);

const runPendingSearchIndexUpdatesDocument = graphql(`
    mutation StoresRunPendingSearchIndexUpdates {
        runPendingSearchIndexUpdates {
            success
        }
    }
`);

const createOwnedProductDocument = graphql(`
    mutation StoresCreateOwnedProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`);

const translations = (name: string) => [
    { languageCode: LanguageCode.en, name, slug: name.toLowerCase().replace(/ /g, '-'), description: name },
];

/**
 * The search index keyed by Store and Market: one text row per variant and language, one price row
 * per Market of each Store which has the variant, and the buy box as the price.
 */
describe('Default search plugin with several Stores', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
        }),
    );
    let m: MarketplaceFixture;
    const numericId = (id: string) => Number(id.replace('T_', ''));

    function repository<T extends ObjectLiteral>(entity: EntityTarget<T>) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function reindex() {
        await awaitRunningJobs(adminClient);
        // A global context rebuilds the index of every Store
        adminClient.setSalesChannelToken(null);
        await adminClient.query(reindexDocument);
        await awaitRunningJobs(adminClient);
    }

    async function shopSearch(token: string, term: string, input: Record<string, unknown> = {}) {
        shopClient.setSalesChannelToken(token);
        const { search } = await shopClient.query(shopSearchDocument, {
            input: { term, take: 100, ...input },
        });
        return search;
    }

    async function shopSearchWithIds(token: string, term: string, input: Record<string, unknown> = {}) {
        shopClient.setSalesChannelToken(token);
        const { search } = await shopClient.query(shopSearchWithIdsDocument, {
            input: { term, take: 100, ...input },
        });
        return search;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        m = await setUpMarketplace(adminClient);
        // The Sellers' offers are in stock, so the default OfferSelectionStrategy picks the cheapest
        for (const seller of [m.acme, m.bolt]) {
            await repository(StockLevel).save(
                new StockLevel({
                    productVariantId: numericId(m.kettle.variantId),
                    stockLocationId: numericId(seller.stockLocationId),
                    stockOnHand: 10,
                    stockAllocated: 0,
                }),
            );
        }
        await reindex();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    it('writes one text row per language and one price row per Market of each Store which has the variant', async () => {
        const variantId = numericId(m.kettle.variantId);
        const items = await repository(SearchItem).find({ where: { productVariantId: variantId } });
        expect(items.map(item => item.languageCode)).toEqual([LanguageCode.en]);

        // The kettle was created in the default Store and assigned to MegaMart. Outlet selects its
        // global products, and has not selected it.
        const prices = await repository(SearchPrice).find({ where: { productVariantId: variantId } });
        expect(prices.map(price => String(price.storeId)).sort()).toEqual(
            ['1', String(numericId(m.megaMart.id))].sort(),
        );
        expect(new Set(prices.map(price => String(price.marketId))).size).toBe(prices.length);
    });

    it('prices a variant with the buy box, and records the lowest and highest offer', async () => {
        const price = await repository(SearchPrice).findOneOrFail({
            where: { productVariantId: numericId(m.kettle.variantId), storeId: numericId(m.megaMart.id) },
        });
        expect({
            sellerId: String(price.sellerId),
            priceWithTax: price.priceWithTax,
            minPriceWithTax: price.minPriceWithTax,
            maxPriceWithTax: price.maxPriceWithTax,
        }).toEqual({
            sellerId: String(numericId(m.acme.id)),
            priceWithTax: MARKETPLACE_PRICES.acme,
            minPriceWithTax: MARKETPLACE_PRICES.acme,
            maxPriceWithTax: MARKETPLACE_PRICES.shop,
        });

        const search = await shopSearch(m.megaMart.token, 'kettle');
        expect(search.items).toEqual([
            {
                productId: m.kettle.productId,
                productName: 'Kettle',
                currencyCode: 'EUR',
                priceWithTax: { value: MARKETPLACE_PRICES.acme },
                offerPriceRangeWithTax: { min: MARKETPLACE_PRICES.acme, max: MARKETPLACE_PRICES.shop },
                purchasable: { isPurchasable: true, reason: null },
            },
        ]);
    });

    it('returns a listed variant without a price last, with a null price', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: { translations: translations('Kettle descaler') },
        });
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'DESCALER',
                    translations: [{ languageCode: LanguageCode.en, name: 'Kettle descaler' }],
                },
            ],
        });
        await adminClient.query(setProductsStoreListingDocument, {
            input: {
                storeIds: [m.megaMart.id],
                productIds: [createProduct.id],
                status: StoreListingStatus.LISTED,
            },
        });
        await awaitRunningJobs(adminClient);

        const search = await shopSearch(m.megaMart.token, 'kettle');
        expect(search.items.map(item => [item.productName, item.priceWithTax, item.purchasable])).toEqual([
            ['Kettle', { value: MARKETPLACE_PRICES.acme }, { isPurchasable: true, reason: null }],
            ['Kettle descaler', null, { isPurchasable: false, reason: 'UNAVAILABLE' }],
        ]);
        expect(search.totalItems).toBe(2);
        // The price range of the response and the price filters leave the descaler out
        expect(search.prices.rangeWithTax).toEqual({
            min: MARKETPLACE_PRICES.acme,
            max: MARKETPLACE_PRICES.acme,
        });
        const inRange = await shopSearch(m.megaMart.token, 'kettle', {
            priceRangeWithTax: { min: 0, max: 1_000_000 },
        });
        expect(inRange.items.map(item => item.productName)).toEqual(['Kettle']);
        const purchasable = await shopSearch(m.megaMart.token, 'kettle', { purchasable: false });
        expect(purchasable.items.map(item => item.productName)).toEqual(['Kettle descaler']);
    });

    it('does not find a Store-owned Product from another Store', async () => {
        adminClient.setSalesChannelToken(m.megaMart.token);
        const { createProduct } = await adminClient.query(createOwnedProductDocument, {
            input: {
                translations: translations('Megamart toaster'),
                owner: { kind: OwnerKind.STORE, storeId: m.megaMart.id },
            },
        });
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'TOASTER',
                    price: 2500,
                    translations: [{ languageCode: LanguageCode.en, name: 'Megamart toaster' }],
                },
            ],
        });
        await awaitRunningJobs(adminClient);

        expect((await shopSearch(m.megaMart.token, 'toaster')).items.map(i => i.productName)).toEqual([
            'Megamart toaster',
        ]);
        expect((await shopSearch(m.outlet.token, 'toaster')).items).toEqual([]);
        adminClient.setSalesChannelToken(m.outlet.token);
        const { search } = await adminClient.query(adminSearchDocument, { input: { term: 'toaster' } });
        expect(search.items).toEqual([]);
    });

    it('finds only the own Products of a Seller in a Seller context, without a price', async () => {
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(null);
        adminClient.setSellerHeader(m.acme.id);
        try {
            await adminClient.query(createProductDocument, {
                input: { translations: translations('Acme kettle stand') },
            });
            // The jobs are read in a global context
            adminClient.setSellerHeader(undefined);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await awaitRunningJobs(adminClient);
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(m.acme.id);
            const { search } = await adminClient.query(adminSearchDocument, { input: { term: 'kettle' } });
            expect(search.items.map(item => item.productName)).toEqual(['Acme kettle stand']);
            expect(search.items[0].storeIds).toEqual([]);
        } finally {
            adminClient.setSellerHeader(undefined);
        }
    });

    // The buy box prefers an offer with stock, while the offer price range spans every priced offer
    it('prices a variant with the offer which has stock, when the cheapest has none', async () => {
        await repository(StockLevel).update(
            {
                productVariantId: numericId(m.kettle.variantId),
                stockLocationId: numericId(m.acme.stockLocationId),
            },
            { stockOnHand: 0 },
        );
        // TODO(v4-channels P7-2): a stock movement will re-price the variant, without a reindex
        await reindex();
        const search = await shopSearch(m.megaMart.token, 'kettle', {
            sort: { price: 'ASC' },
            priceRangeWithTax: { min: MARKETPLACE_PRICES.bolt, max: MARKETPLACE_PRICES.bolt },
        });
        expect(
            search.items.map(item => [item.productName, item.priceWithTax, item.offerPriceRangeWithTax]),
        ).toEqual([
            [
                'Kettle',
                { value: MARKETPLACE_PRICES.bolt },
                { min: MARKETPLACE_PRICES.acme, max: MARKETPLACE_PRICES.shop },
            ],
        ]);
    });

    it('lists all Stores in a global context and only the active Store in a Store context', async () => {
        adminClient.setSalesChannelToken(null);
        const { search: globalSearch } = await adminClient.query(adminSearchDocument, {
            input: { term: 'kettle', groupByProduct: true },
        });
        const globalKettle = globalSearch.items.find(item => item.productId === m.kettle.productId);
        expect(globalKettle?.storeIds.slice().sort()).toEqual(['T_1', m.megaMart.id].sort());

        adminClient.setSalesChannelToken(m.megaMart.token);
        const { search: storeSearch } = await adminClient.query(adminSearchDocument, {
            input: { term: 'kettle', groupByProduct: true },
        });
        const storeKettle = storeSearch.items.find(item => item.productId === m.kettle.productId);
        expect(storeKettle?.storeIds).toEqual([m.megaMart.id]);
    });

    it('filters private and cross-Store Collections and FacetValues from Shop search inputs and results', async () => {
        // 1. Create a private Facet + public Facet owned by the default Store
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createFacet: privateFacet } = await adminClient.query(createFacetDocument, {
            input: {
                code: 'internal-margin',
                isPrivate: true,
                translations: [{ languageCode: LanguageCode.en, name: 'Internal Margin' }],
                values: [
                    {
                        code: 'high',
                        translations: [{ languageCode: LanguageCode.en, name: 'High' }],
                    },
                ],
            },
        });
        const privateFacetValueId = privateFacet.values[0].id;

        const { createFacet: defaultOnlyFacet } = await adminClient.query(createFacetDocument, {
            input: {
                code: 'default-store-tag',
                isPrivate: false,
                translations: [{ languageCode: LanguageCode.en, name: 'Default Store Tag' }],
                values: [
                    {
                        code: 'featured',
                        translations: [{ languageCode: LanguageCode.en, name: 'Featured' }],
                    },
                ],
            },
        });
        const defaultOnlyFacetValueId = defaultOnlyFacet.values[0].id;
        // Every Store reads the global Facets, so the default Store owns this one (Store id 1)
        await repository(Facet).update(numericId(defaultOnlyFacet.id), { ownerStoreId: 1 });
        await repository(FacetValue).update(numericId(defaultOnlyFacetValueId), { ownerStoreId: 1 });

        // Attach both FacetValues to Kettle (which is listed in both default Store and MegaMart)
        await adminClient.query(updateProductDocument, {
            input: {
                id: m.kettle.productId,
                facetValueIds: [privateFacetValueId, defaultOnlyFacetValueId],
            },
        });

        // 2. Create a private Collection, a global hidden-in-default-Store Collection,
        // a public default-only Collection (not assigned to MegaMart), and a MegaMart Collection
        const variantFilter = [
            {
                code: 'facet-value-filter',
                arguments: [
                    { name: 'facetValueIds', value: JSON.stringify([defaultOnlyFacetValueId]) },
                    { name: 'containsAny', value: 'false' },
                ],
            },
        ];
        const { createCollection: privateCol } = await adminClient.query(createCollectionDocument, {
            input: {
                isPrivate: true,
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Private Kettles',
                        slug: 'private-kettles',
                        description: '',
                    },
                ],
                filters: variantFilter,
            },
        });
        const { createCollection: defaultOnlyCol } = await adminClient.query(createCollectionDocument, {
            input: {
                isPrivate: false,
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Default Only Kettles',
                        slug: 'default-only-kettles',
                        description: '',
                    },
                ],
                filters: variantFilter,
            },
        });
        const { createCollection: hiddenGlobalCol } = await adminClient.query(createCollectionDocument, {
            input: {
                isPrivate: false,
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Hidden Global Kettles',
                        slug: 'hidden-global-kettles',
                        description: '',
                    },
                ],
                filters: variantFilter,
            },
        });
        // Hide hiddenGlobalCol in the default Store (ALL_EXCEPT globalCatalog -> enabled: false row)
        await repository(CollectionStore).save(
            Object.assign(new CollectionStore(), {
                collectionId: numericId(hiddenGlobalCol.id),
                storeId: 1,
                enabled: false,
            }),
        );

        adminClient.setSalesChannelToken(m.megaMart.token);
        const { createCollection: megaMartCol } = await adminClient.query(createCollectionDocument, {
            input: {
                isPrivate: false,
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'MegaMart Kettles',
                        slug: 'megamart-kettles',
                        description: '',
                    },
                ],
                filters: variantFilter,
            },
        });
        // Remove the default Store's CollectionStore row so megaMartCol belongs exclusively to MegaMart
        // (and is NOT a member of the default Store)
        await repository(CollectionStore).delete({
            collectionId: numericId(megaMartCol.id),
            storeId: 1,
        });

        await awaitRunningJobs(adminClient);
        await reindex();

        // Shop API in default Store:
        // - Private FacetValue filter returns nothing
        const byPrivateFacet = await shopSearchWithIds(E2E_DEFAULT_SALES_CHANNEL_TOKEN, 'kettle', {
            facetValueFilters: [{ and: privateFacetValueId }],
        });
        expect(byPrivateFacet.items).toEqual([]);

        // - Private Collection id/ids/slug filters return nothing
        for (const filter of [
            { collectionId: privateCol.id },
            { collectionIds: [privateCol.id] },
            { collectionSlug: 'private-kettles' },
            { collectionSlugs: ['private-kettles'] },
        ]) {
            const res = await shopSearchWithIds(E2E_DEFAULT_SALES_CHANNEL_TOKEN, 'kettle', filter);
            expect(res.items).toEqual([]);
        }

        // - Hidden-in-Store global Collection is excluded from Shop search filter, search.collections, and item.collectionIds
        const byHiddenCol = await shopSearchWithIds(E2E_DEFAULT_SALES_CHANNEL_TOKEN, 'kettle', {
            collectionId: hiddenGlobalCol.id,
        });
        expect(byHiddenCol.items).toEqual([]);

        // - MegaMart-only Collection (not in default Store) cannot be used to filter in default Store Shop API
        const byMegaMartOnlyCol = await shopSearchWithIds(E2E_DEFAULT_SALES_CHANNEL_TOKEN, 'kettle', {
            collectionId: megaMartCol.id,
        });
        expect(byMegaMartOnlyCol.items).toEqual([]);

        // - Returned ID arrays on SearchResult exclude private facet/collection, hidden collection, and MegaMart-only collection
        const defaultShopRes = await shopSearchWithIds(E2E_DEFAULT_SALES_CHANNEL_TOKEN, 'kettle');
        const defaultKettle = defaultShopRes.items.find(i => i.productId === m.kettle.productId);
        expect(defaultKettle?.facetValueIds).not.toContain(privateFacetValueId);
        expect(defaultKettle?.facetIds).not.toContain(privateFacet.id);
        expect(defaultKettle?.facetValueIds).toContain(defaultOnlyFacetValueId);
        expect(defaultKettle?.collectionIds).toContain(defaultOnlyCol.id);
        expect(defaultKettle?.collectionIds).not.toContain(privateCol.id);
        expect(defaultKettle?.collectionIds).not.toContain(hiddenGlobalCol.id);
        expect(defaultKettle?.collectionIds).not.toContain(megaMartCol.id);
        expect(defaultShopRes.collections.map(c => c.collection.id)).toContain(defaultOnlyCol.id);
        expect(defaultShopRes.collections.map(c => c.collection.id)).not.toContain(hiddenGlobalCol.id);
        expect(defaultShopRes.collections.map(c => c.collection.id)).not.toContain(privateCol.id);
        expect(defaultShopRes.collections.map(c => c.collection.id)).not.toContain(megaMartCol.id);

        // Shop API & Store Admin in MegaMart:
        // - Default Store's Collection (not assigned to MegaMart) cannot be used to filter or leaked in item IDs
        const megaByDefaultCol = await shopSearchWithIds(m.megaMart.token, 'kettle', {
            collectionId: defaultOnlyCol.id,
        });
        expect(megaByDefaultCol.items).toEqual([]);
        const megaByDefaultCols = await shopSearchWithIds(m.megaMart.token, 'kettle', {
            collectionIds: [defaultOnlyCol.id],
        });
        expect(megaByDefaultCols.items).toEqual([]);

        // - Default Store's FacetValue (not assigned to MegaMart) cannot be used to filter or leaked in item IDs
        const megaByDefaultFacet = await shopSearchWithIds(m.megaMart.token, 'kettle', {
            facetValueFilters: [{ and: defaultOnlyFacetValueId }],
        });
        expect(megaByDefaultFacet.items).toEqual([]);
        const megaShopRes = await shopSearchWithIds(m.megaMart.token, 'kettle');
        const megaKettle = megaShopRes.items.find(i => i.productId === m.kettle.productId);
        expect(megaKettle?.facetValueIds).not.toContain(defaultOnlyFacetValueId);
        expect(megaKettle?.facetIds).not.toContain(defaultOnlyFacet.id);
        expect(megaKettle?.facetValueIds).not.toContain(privateFacetValueId);
        expect(megaKettle?.collectionIds).toContain(megaMartCol.id);
        expect(megaKettle?.collectionIds).not.toContain(defaultOnlyCol.id);
        expect(megaKettle?.collectionIds).not.toContain(privateCol.id);

        // Store Admin in MegaMart also cannot filter by or see Default Store's unassigned Collection/FacetValue
        adminClient.setSalesChannelToken(m.megaMart.token);
        const { search: megaAdminByDefaultCol } = await adminClient.query(adminSearchWithIdsDocument, {
            input: { term: 'kettle', collectionId: defaultOnlyCol.id },
        });
        expect(megaAdminByDefaultCol.items).toEqual([]);
        const { search: megaAdminByDefaultFacet } = await adminClient.query(adminSearchWithIdsDocument, {
            input: { term: 'kettle', facetValueFilters: [{ and: defaultOnlyFacetValueId }] },
        });
        expect(megaAdminByDefaultFacet.items).toEqual([]);
        const { search: megaAdminRes } = await adminClient.query(adminSearchWithIdsDocument, {
            input: { term: 'kettle' },
        });
        const megaAdminKettle = megaAdminRes.items.find(i => i.productId === m.kettle.productId);
        expect(megaAdminKettle?.collectionIds).not.toContain(defaultOnlyCol.id);
        expect(megaAdminKettle?.facetValueIds).not.toContain(defaultOnlyFacetValueId);
        expect(megaAdminKettle?.facetIds).not.toContain(defaultOnlyFacet.id);

        // Global Admin in a global context sees private Facet, private Collection, AND MegaMart-only Collection
        adminClient.setSalesChannelToken(null);
        const { search: adminPrivateRes } = await adminClient.query(adminSearchWithIdsDocument, {
            input: {
                term: 'kettle',
                facetValueFilters: [{ and: privateFacetValueId }],
                collectionId: privateCol.id,
            },
        });
        expect(adminPrivateRes.items.map(i => i.productId)).toContain(m.kettle.productId);
        const adminKettle = adminPrivateRes.items.find(i => i.productId === m.kettle.productId);
        expect(adminKettle?.facetValueIds).toContain(privateFacetValueId);
        expect(adminKettle?.collectionIds).toContain(privateCol.id);
        expect(adminKettle?.collectionIds).toContain(megaMartCol.id);

        const { search: adminByMegaMartOnlyCol } = await adminClient.query(adminSearchWithIdsDocument, {
            input: {
                term: 'kettle',
                collectionId: megaMartCol.id,
            },
        });
        expect(adminByMegaMartOnlyCol.items.map(i => i.productId)).toContain(m.kettle.productId);
    });

    it('forbids Seller contexts from pendingSearchIndexUpdates and runPendingSearchIndexUpdates', async () => {
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(null);
        adminClient.setSellerHeader(m.acme.id);
        try {
            await expect(adminClient.query(pendingSearchIndexUpdatesDocument)).rejects.toThrow(
                'You are not currently authorized to perform this action',
            );
            await expect(adminClient.query(runPendingSearchIndexUpdatesDocument)).rejects.toThrow(
                'You are not currently authorized to perform this action',
            );
        } finally {
            adminClient.setSellerHeader(undefined);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    });
});
