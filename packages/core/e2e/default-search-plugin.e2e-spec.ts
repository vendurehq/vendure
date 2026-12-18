/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    GlobalFlag,
    JobState,
    LanguageCode,
    SortOrder,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { pick } from '@vendure/common/lib/pick';
import {
    ChannelAssignmentService,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    EventBus,
    facetValueCollectionFilter,
    mergeConfig,
    StoreStockSettingsEvent,
    variantNameCollectionFilter,
} from '@vendure/core';
import {
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    reindexDocument,
    searchGetAssetsDocument,
    searchGetPricesDocument,
    searchProductsAdminDocument,
} from './graphql/admin-definitions';
import { graphql as graphqlAdmin, ResultOf, VariablesOf } from './graphql/graphql-admin';
import {
    addOptionGroupToProductDocument,
    createCollectionDocument,
    createFacetDocument,
    createProductDocument,
    createProductOptionGroupDocument,
    createProductVariantsDocument,
    deleteAssetDocument,
    deleteProductDocument,
    deleteProductVariantDocument,
    getRunningJobsDocument,
    updateAssetDocument,
    updateCollectionDocument,
    updateGlobalSettingsDocument,
    updateProductDocument,
    updateProductVariantsDocument,
    updateTaxRateDocument,
} from './graphql/shared-definitions';
import {
    searchCollectionsDocument,
    searchFacetValuesDocument,
    searchGetPricesShopDocument,
    searchProductsShopDocument,
} from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';

const searchPageWithStatsDocument = graphqlAdmin(`
    query SearchPageWithStats($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
            }
            facetValues {
                count
                facetValue {
                    id
                }
            }
            collections {
                count
                collection {
                    id
                }
            }
            prices {
                range {
                    min
                    max
                }
                rangeWithTax {
                    min
                    max
                }
            }
        }
    }
`);

const setProductsStoreListingDocument = graphqlAdmin(`
    mutation SearchTestSetProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const setProductVariantsStoreListingDocument = graphqlAdmin(`
    mutation SearchTestSetVariantsStoreListing($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
        }
    }
`);

const updateStoreDocument = graphqlAdmin(`
    mutation SearchTestUpdateStore($input: UpdateStoreInput!) {
        updateStore(input: $input) {
            id
        }
    }
`);

const updateMarketDocument = graphqlAdmin(`
    mutation SearchTestUpdateMarket($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
        }
    }
`);

const getDefaultMarketDocument = graphqlAdmin(`
    query SearchTestDefaultMarket($id: ID!) {
        store(id: $id) {
            defaultMarket {
                id
            }
        }
    }
`);

// The code of the Store which a new install starts with
const DEFAULT_STORE_CODE = 'default-store';

type SearchInput = VariablesOf<typeof searchProductsAdminDocument>['input'];

type SearchProductsShopInput = VariablesOf<typeof searchProductsShopDocument>['input'];
type SearchProductsShopQueryVariablesExt = {
    input: SearchProductsShopInput & {
        // This input field is added by the `indexStockStatus` option (on by default),
        // and therefore not included in the generated type. Therefore
        // we need to manually patch it here.
        inStock?: boolean;
    };
};

describe('Default search plugin', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            // Used without `init()`, so that the default options (indexStockStatus on) are what
            // is tested.
            plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-default-search.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // We have extra time here because a lot of jobs are
        // triggered from all the product updates
        await awaitRunningJobs(adminClient, 30_000, 1000);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    /** Lists, or with another status unlists, Products in a Store, from the default Store's context. */
    async function listProducts(storeId: string, productIds: string[], status = StoreListingStatus.LISTED) {
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(setProductsStoreListingDocument, {
            input: { storeIds: [storeId], productIds, status },
        });
    }

    async function listVariants(
        storeId: string,
        productVariantIds: string[],
        status = StoreListingStatus.LISTED,
    ) {
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(setProductVariantsStoreListingDocument, {
            input: { storeIds: [storeId], productVariantIds, status },
        });
    }

    function testProductsShop(input: SearchProductsShopQueryVariablesExt['input']) {
        return shopClient.query(searchProductsShopDocument, { input });
    }

    function testProductsAdmin(input: SearchInput) {
        return adminClient.query(searchProductsAdminDocument, { input });
    }

    type TestProducts = (
        input: SearchInput,
    ) => Promise<ResultOf<typeof searchProductsShopDocument> | ResultOf<typeof searchProductsAdminDocument>>;

    async function testGroupByProduct(testProducts: TestProducts) {
        const result = await testProducts({
            groupByProduct: true,
        });

        expect(result.search.totalItems).toBe(20);
    }

    async function testNoGrouping(testProducts: TestProducts) {
        const result = await testProducts({
            groupByProduct: false,
        });

        expect(result.search.totalItems).toBe(34);
    }

    async function testSortingWithGrouping(
        testProducts: TestProducts,
        sortBy: keyof NonNullable<SearchInput['sort']>,
    ) {
        const result = await testProducts({
            groupByProduct: true,
            sort: {
                [sortBy]: SortOrder.ASC,
            },
            take: 3,
        });

        const expected =
            sortBy === 'name'
                ? ['Bonsai Tree', 'Boxing Gloves', 'Camera Lens']
                : ['Skipping Rope', 'Tripod', 'Spiky Cactus'];

        expect(result.search.items.map(i => i.productName)).toEqual(expected);
    }

    async function testSortingNoGrouping(
        testProducts: TestProducts,
        sortBy: keyof NonNullable<SearchInput['sort']>,
    ) {
        const result = await testProducts({
            groupByProduct: false,
            sort: {
                [sortBy]: SortOrder.DESC,
            },
            take: 3,
        });

        const expected =
            sortBy === 'name'
                ? ['USB Cable', 'Tripod', 'Tent']
                : ['Road Bike', 'Laptop 15 inch 16GB', 'Laptop 13 inch 16GB'];

        expect(result.search.items.map(i => i.productVariantName)).toEqual(expected);
    }

    /**
     * Clients generated from the GraphQL schema commonly send `sort: {}` when the user has not
     * selected a sort order. Since an empty object is truthy, this used to be treated as an
     * explicit sort, which suppressed the relevance ordering that applies when searching by term.
     */
    async function testRelevanceSortingWithEmptySortObject(testProducts: TestProducts) {
        const result = await testProducts({
            term: 'slr',
            groupByProduct: true,
            sort: {},
        });

        // "Slr Camera" matches on the product name whereas "Camera Lens" only matches in the
        // description, so the higher-scoring "Slr Camera" must come first, even though it has the
        // higher productVariantId, which is the fallback ordering used when no score is applied.
        expect(result.search.items.map(i => i.productName)).toEqual(['Slr Camera', 'Camera Lens']);
    }

    async function testMatchSearchTerm(testProducts: TestProducts) {
        const result = await testProducts({
            term: 'camera',
            groupByProduct: true,
            sort: {
                name: SortOrder.ASC,
            },
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Camera Lens',
            'Instant Camera',
            'Slr Camera',
        ]);
    }

    async function testMatchPartialSearchTerm(testProducts: TestProducts) {
        const result = await testProducts({
            term: 'lap',
            groupByProduct: true,
            sort: {
                name: SortOrder.ASC,
            },
        });

        expect(result.search.items.map(i => i.productName)).toEqual(['Laptop']);
    }

    async function testMatchFacetIdsAnd(testProducts: TestProducts) {
        const result = await testProducts({
            facetValueFilters: [{ and: 'T_1' }, { and: 'T_2' }],
            groupByProduct: true,
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Laptop',
            'Curvy Monitor',
            'Gaming PC',
            'Hard Drive',
            'Clacky Keyboard',
            'USB Cable',
        ]);
    }

    async function testMatchFacetIdsOr(testProducts: TestProducts) {
        const result = await testProducts({
            facetValueFilters: [{ or: ['T_1', 'T_5'] }],
            groupByProduct: true,
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Laptop',
            'Curvy Monitor',
            'Gaming PC',
            'Hard Drive',
            'Clacky Keyboard',
            'USB Cable',
            'Instant Camera',
            'Camera Lens',
            'Tripod',
            'Slr Camera',
            'Spiky Cactus',
            'Orchid',
            'Bonsai Tree',
        ]);
    }

    async function testMatchFacetValueFiltersAnd(testProducts: TestProducts) {
        const result = await testProducts({
            groupByProduct: true,
            facetValueFilters: [{ and: 'T_1' }, { and: 'T_2' }],
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Laptop',
            'Curvy Monitor',
            'Gaming PC',
            'Hard Drive',
            'Clacky Keyboard',
            'USB Cable',
        ]);
    }

    async function testMatchFacetValueFiltersOr(testProducts: TestProducts) {
        const result = await testProducts({
            groupByProduct: true,
            facetValueFilters: [{ or: ['T_1', 'T_5'] }],
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Laptop',
            'Curvy Monitor',
            'Gaming PC',
            'Hard Drive',
            'Clacky Keyboard',
            'USB Cable',
            'Instant Camera',
            'Camera Lens',
            'Tripod',
            'Slr Camera',
            'Spiky Cactus',
            'Orchid',
            'Bonsai Tree',
        ]);
    }

    async function testMatchFacetValueFiltersOrWithAnd(testProducts: TestProducts) {
        const result = await testProducts({
            groupByProduct: true,
            facetValueFilters: [{ and: 'T_1' }, { or: ['T_2', 'T_3'] }],
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Laptop',
            'Curvy Monitor',
            'Gaming PC',
            'Hard Drive',
            'Clacky Keyboard',
            'USB Cable',
            'Instant Camera',
            'Camera Lens',
            'Tripod',
            'Slr Camera',
        ]);
    }

    async function testMatchFacetValueFiltersWithFacetIdsOr(testProducts: TestProducts) {
        const result = await testProducts({
            facetValueFilters: [{ or: ['T_2', 'T_3'] }, { and: 'T_1' }],
            groupByProduct: true,
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Laptop',
            'Curvy Monitor',
            'Gaming PC',
            'Hard Drive',
            'Clacky Keyboard',
            'USB Cable',
            'Instant Camera',
            'Camera Lens',
            'Tripod',
            'Slr Camera',
        ]);
    }

    async function testMatchFacetValueFiltersWithFacetIdsAnd(testProducts: TestProducts) {
        const result = await testProducts({
            facetValueFilters: [{ and: 'T_1' }, { and: 'T_3' }],
            groupByProduct: true,
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Instant Camera',
            'Camera Lens',
            'Tripod',
            'Slr Camera',
        ]);
    }

    async function testMatchCollectionId(testProducts: TestProducts) {
        const result = await testProducts({
            collectionId: 'T_2',
            groupByProduct: true,
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Spiky Cactus',
            'Orchid',
            'Bonsai Tree',
        ]);
    }

    async function testMatchCollectionSlug(testProducts: TestProducts) {
        const result = await testProducts({
            collectionSlug: 'plants',
            groupByProduct: true,
        });

        expect(result.search.items.map(i => i.productName)).toEqual([
            'Spiky Cactus',
            'Orchid',
            'Bonsai Tree',
        ]);
    }

    async function testMatchCollectionIds(testProducts: TestProducts) {
        const result = await testProducts({
            collectionIds: ['T_2', 'T_3'],
            groupByProduct: true,
        });

        // Should return products from both Plants (T_2) and Electronics (T_3) collections
        // Plants has 3 products in the default test data
        expect(result.search.items.length).toBeGreaterThanOrEqual(3);
        expect(result.search.totalItems).toBeGreaterThanOrEqual(3);

        const productNames = result.search.items.map(i => i.productName);

        // Verify that products from Plants collection are included
        expect(productNames).toContain('Bonsai Tree');
        expect(productNames).toContain('Orchid');
        expect(productNames).toContain('Spiky Cactus');
    }

    async function testMatchCollectionSlugs(testProducts: TestProducts) {
        const result = await testProducts({
            collectionSlugs: ['plants', 'electronics'],
            groupByProduct: true,
        });

        // Should return products from both Plants and Electronics collections
        // Plants has 3 products in the default test data
        expect(result.search.items.length).toBeGreaterThanOrEqual(3);
        expect(result.search.totalItems).toBeGreaterThanOrEqual(3);

        const productNames = result.search.items.map(i => i.productName);

        // Verify that products from Plants collection are included
        expect(productNames).toContain('Bonsai Tree');
        expect(productNames).toContain('Orchid');
        expect(productNames).toContain('Spiky Cactus');
    }

    async function testCollectionIdsEdgeCases(testProducts: TestProducts) {
        // Test with duplicate IDs - should handle gracefully
        const resultWithDuplicates = await testProducts({
            collectionIds: ['T_2', 'T_2', 'T_2'],
            groupByProduct: true,
        });

        // Should still return Plants collection products, de-duplicated
        expect(resultWithDuplicates.search.items.map(i => i.productName).sort()).toEqual([
            'Bonsai Tree',
            'Orchid',
            'Spiky Cactus',
        ]);

        // Test with non-existent collection ID - should return no results
        const resultNonExistent = await testProducts({
            collectionIds: ['T_999'],
            groupByProduct: true,
        });

        expect(resultNonExistent.search.items).toEqual([]);
        expect(resultNonExistent.search.totalItems).toBe(0);
    }

    async function testCollectionSlugsEdgeCases(testProducts: TestProducts) {
        // Test with duplicate slugs - should handle gracefully
        const resultWithDuplicates = await testProducts({
            collectionSlugs: ['plants', 'plants', 'plants'],
            groupByProduct: true,
        });

        // Should still return Plants collection products, de-duplicated
        expect(resultWithDuplicates.search.items.map(i => i.productName).sort()).toEqual([
            'Bonsai Tree',
            'Orchid',
            'Spiky Cactus',
        ]);

        // Test with non-existent collection slug - should return no results
        const resultNonExistent = await testProducts({
            collectionSlugs: ['non-existent'],
            groupByProduct: true,
        });

        expect(resultNonExistent.search.items).toEqual([]);
        expect(resultNonExistent.search.totalItems).toBe(0);
    }

    async function testSinglePrices(
        client: SimpleGraphQLClient,
        document:
            | typeof searchGetPricesDocument
            | typeof searchGetPricesShopDocument = searchGetPricesDocument,
    ) {
        const result = await client.query(document, {
            input: {
                groupByProduct: false,
                take: 3,
            },
        });

        expect(result.search.items).toEqual([
            {
                price: { value: 129900 },
                priceWithTax: { value: 155880 },
            },
            {
                price: { value: 139900 },
                priceWithTax: { value: 167880 },
            },
            {
                price: { value: 219900 },
                priceWithTax: { value: 263880 },
            },
        ]);
    }

    async function testPriceRanges(
        client: SimpleGraphQLClient,
        document:
            | typeof searchGetPricesDocument
            | typeof searchGetPricesShopDocument = searchGetPricesDocument,
    ) {
        const result = await client.query(document, {
            input: {
                groupByProduct: true,
                take: 3,
            },
        });

        expect(result.search.items).toEqual([
            {
                price: { min: 129900, max: 229900 },
                priceWithTax: { min: 155880, max: 275880 },
            },
            {
                price: { min: 14374, max: 16994 },
                priceWithTax: { min: 17249, max: 20393 },
            },
            {
                price: { min: 93120, max: 109995 },
                priceWithTax: { min: 111744, max: 131994 },
            },
        ]);
    }

    describe('shop api', () => {
        it('group by product', () => testGroupByProduct(testProductsShop));

        it('no grouping', () => testNoGrouping(testProductsShop));

        it('matches search term', () => testMatchSearchTerm(testProductsShop));

        it('matches partial search term', () => testMatchPartialSearchTerm(testProductsShop));

        // https://github.com/vendurehq/vendure/security/advisories/GHSA-9pp3-53p2-ww9v
        it('does not error when search term contains special characters', async () => {
            // A single quote in the search term should not cause a tsquery
            // syntax error on Postgres. On other DBs this is a no-op.
            const result = await testProductsShop({
                term: "laptop'",
                groupByProduct: true,
            });
            expect(result.search.totalItems).toBeDefined();
        });

        it('matches by facetId with AND operator', () => testMatchFacetIdsAnd(testProductsShop));

        it('matches by facetId with OR operator', () => testMatchFacetIdsOr(testProductsShop));

        it('matches by FacetValueFilters AND', () => testMatchFacetValueFiltersAnd(testProductsShop));

        it('matches by FacetValueFilters OR', () => testMatchFacetValueFiltersOr(testProductsShop));

        it('matches by FacetValueFilters OR and AND', () =>
            testMatchFacetValueFiltersOrWithAnd(testProductsShop));

        it('matches by FacetValueFilters with facetId OR operator', () =>
            testMatchFacetValueFiltersWithFacetIdsOr(testProductsShop));

        it('matches by FacetValueFilters with facetId AND operator', () =>
            testMatchFacetValueFiltersWithFacetIdsAnd(testProductsShop));

        it('matches by collectionId', () => testMatchCollectionId(testProductsShop));

        it('matches by collectionSlug', () => testMatchCollectionSlug(testProductsShop));

        it('matches by multiple collectionIds', () => testMatchCollectionIds(testProductsShop));

        it('matches by multiple collectionSlugs', () => testMatchCollectionSlugs(testProductsShop));

        it('handles collectionIds edge cases', () => testCollectionIdsEdgeCases(testProductsShop));

        it('handles collectionSlugs edge cases', () => testCollectionSlugsEdgeCases(testProductsShop));

        it('single prices', () => testSinglePrices(shopClient, searchGetPricesShopDocument));

        it('price ranges', () => testPriceRanges(shopClient, searchGetPricesShopDocument));

        // The total, counts and price range are read from the first row of the page, and from an
        // empty row when the page is past the end
        it('returns the total, counts and price range with every page, also an empty one', async () => {
            const query = (skip: number) =>
                adminClient.query(searchPageWithStatsDocument, {
                    input: { groupByProduct: true, take: 5, skip },
                });
            const first = await query(0);
            const second = await query(5);
            const pastTheEnd = await query(1000);

            // The counts come from an aggregate with no order, so they are compared by id
            const statsOf = ({ search }: typeof first) => ({
                totalItems: search.totalItems,
                prices: search.prices,
                facetValues: [...search.facetValues].sort((a, b) =>
                    a.facetValue.id.localeCompare(b.facetValue.id),
                ),
                collections: [...search.collections].sort((a, b) =>
                    a.collection.id.localeCompare(b.collection.id),
                ),
            });
            expect(first.search.items).toHaveLength(5);
            expect(first.search.totalItems).toBe(20);
            expect(first.search.facetValues.length).toBeGreaterThan(0);
            expect(first.search.prices.range).not.toBeNull();
            expect(second.search.items).toHaveLength(5);
            expect(pastTheEnd.search.items).toEqual([]);
            expect(statsOf(second)).toEqual(statsOf(first));
            expect(statsOf(pastTheEnd)).toEqual(statsOf(first));
        });

        it('returns correct facetValues when not grouped by product', async () => {
            const result = await shopClient.query(searchFacetValuesDocument, {
                input: {
                    groupByProduct: false,
                },
            });
            expect(result.search.facetValues).toEqual([
                { count: 21, facetValue: { id: 'T_1', name: 'electronics' } },
                { count: 17, facetValue: { id: 'T_2', name: 'computers' } },
                { count: 4, facetValue: { id: 'T_3', name: 'photo' } },
                { count: 10, facetValue: { id: 'T_4', name: 'sports equipment' } },
                { count: 3, facetValue: { id: 'T_5', name: 'home & garden' } },
                { count: 3, facetValue: { id: 'T_6', name: 'plants' } },
            ]);
        });

        it('returns correct facetValues when grouped by product', async () => {
            const result = await shopClient.query(searchFacetValuesDocument, {
                input: {
                    groupByProduct: true,
                },
            });
            expect(result.search.facetValues).toEqual([
                { count: 10, facetValue: { id: 'T_1', name: 'electronics' } },
                { count: 6, facetValue: { id: 'T_2', name: 'computers' } },
                { count: 4, facetValue: { id: 'T_3', name: 'photo' } },
                { count: 7, facetValue: { id: 'T_4', name: 'sports equipment' } },
                { count: 3, facetValue: { id: 'T_5', name: 'home & garden' } },
                { count: 3, facetValue: { id: 'T_6', name: 'plants' } },
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/1236
        it('returns correct facetValues when not grouped by product, with search term', async () => {
            const result = await shopClient.query(searchFacetValuesDocument, {
                input: {
                    groupByProduct: false,
                    term: 'laptop',
                },
            });
            expect(result.search.facetValues).toEqual([
                { count: 4, facetValue: { id: 'T_1', name: 'electronics' } },
                { count: 4, facetValue: { id: 'T_2', name: 'computers' } },
            ]);
        });

        it('omits facetValues of private facets', async () => {
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: {
                    code: 'profit-margin',
                    isPrivate: true,
                    translations: [{ languageCode: LanguageCode.en, name: 'Profit Margin' }],
                    values: [
                        {
                            code: 'massive',
                            translations: [{ languageCode: LanguageCode.en, name: 'massive' }],
                        },
                    ],
                },
            });
            await adminClient.query(updateProductDocument, {
                input: {
                    id: 'T_2',
                    // T_1 & T_2 are the existing facetValues (electronics & photo)
                    facetValueIds: ['T_1', 'T_2', createFacet.values[0].id],
                },
            });

            await awaitRunningJobs(adminClient);

            const result = await shopClient.query(searchFacetValuesDocument, {
                input: {
                    groupByProduct: true,
                },
            });
            expect(result.search.facetValues).toEqual([
                { count: 10, facetValue: { id: 'T_1', name: 'electronics' } },
                { count: 6, facetValue: { id: 'T_2', name: 'computers' } },
                { count: 4, facetValue: { id: 'T_3', name: 'photo' } },
                { count: 7, facetValue: { id: 'T_4', name: 'sports equipment' } },
                { count: 3, facetValue: { id: 'T_5', name: 'home & garden' } },
                { count: 3, facetValue: { id: 'T_6', name: 'plants' } },
            ]);
        });

        it('returns correct collections when not grouped by product', async () => {
            const result = await shopClient.query(searchCollectionsDocument, {
                input: {
                    groupByProduct: false,
                },
            });
            expect(result.search.collections).toEqual([
                { collection: { id: 'T_2', name: 'Plants' }, count: 3 },
            ]);
        });

        it('returns correct collections when grouped by product', async () => {
            const result = await shopClient.query(searchCollectionsDocument, {
                input: {
                    groupByProduct: true,
                },
            });
            expect(result.search.collections).toEqual([
                { collection: { id: 'T_2', name: 'Plants' }, count: 3 },
            ]);
        });

        it('encodes the productId and productVariantId', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: false,
                    take: 1,
                },
            });
            expect(pick(result.search.items[0], ['productId', 'productVariantId'])).toEqual({
                productId: 'T_1',
                productVariantId: 'T_1',
            });
        });

        it('sort name with grouping', () => testSortingWithGrouping(testProductsShop, 'name'));

        it('sort price with grouping', () => testSortingWithGrouping(testProductsShop, 'price'));

        it('sort name without grouping', () => testSortingNoGrouping(testProductsShop, 'name'));

        it('sort price without grouping', () => testSortingNoGrouping(testProductsShop, 'price'));

        it('sorts by relevance when sort is an empty object', () =>
            testRelevanceSortingWithEmptySortObject(testProductsShop));

        it('omits results for disabled ProductVariants', async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: 'T_3', enabled: false }],
            });
            await awaitRunningJobs(adminClient);
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: false,
                    take: 3,
                },
            });
            expect(result.search.items.map(i => i.productVariantId)).toEqual(['T_1', 'T_2', 'T_4']);
        });

        it('encodes collectionIds', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: false,
                    term: 'cactus',
                    take: 1,
                },
            });

            expect(result.search.items[0].collectionIds).toEqual(['T_2']);
        });

        it('inStock is false and not grouped by product', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: false,
                    inStock: false,
                },
            });
            expect(result.search.totalItems).toBe(2);
        });

        it('inStock is false and grouped by product', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: true,
                    inStock: false,
                },
            });
            expect(result.search.totalItems).toBe(1);
        });

        it('inStock is true and not grouped by product', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: false,
                    inStock: true,
                },
            });
            expect(result.search.totalItems).toBe(31);
        });

        it('inStock is true and grouped by product', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: true,
                    inStock: true,
                },
            });
            expect(result.search.totalItems).toBe(19);
        });

        it('inStock is undefined and not grouped by product', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: false,
                    inStock: undefined,
                },
            });
            expect(result.search.totalItems).toBe(33);
        });

        it('inStock is undefined and grouped by product', async () => {
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    groupByProduct: true,
                    inStock: undefined,
                },
            });
            expect(result.search.totalItems).toBe(20);
        });

        // #2908 — a Store's trackInventory decides whether its INHERIT variants are in stock,
        // so changing it reindexes the Store
        it('reindexes the Store when its trackInventory changes', async () => {
            const getVariantTracking = graphqlAdmin(`
                query SearchTestVariantTracking($id: ID!) {
                    productVariant(id: $id) {
                        id
                        trackInventory
                    }
                }
            `);
            const { search } = await shopClient.query(searchProductsShopDocument, {
                input: { groupByProduct: false, inStock: false },
            });
            const outOfStockIds = search.items.map(i => i.productVariantId);
            expect(outOfStockIds.length).toBeGreaterThan(0);
            const original: Array<{ id: string; trackInventory: GlobalFlag }> = [];
            for (const id of outOfStockIds) {
                const { productVariant } = await adminClient.query(getVariantTracking, { id });
                original.push({ id, trackInventory: productVariant!.trackInventory as GlobalFlag });
            }
            // Let the Store decide for these variants.
            await adminClient.query(updateProductVariantsDocument, {
                input: outOfStockIds.map(id => ({ id, trackInventory: GlobalFlag.INHERIT })),
            });
            await awaitRunningJobs(adminClient);
            try {
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: false },
                });
                await awaitRunningJobs(adminClient);

                const afterUntracked = await shopClient.query(searchProductsShopDocument, {
                    input: { groupByProduct: false, inStock: false },
                });
                expect(afterUntracked.search.totalItems).toBe(0);
            } finally {
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: true },
                });
                await adminClient.query(updateProductVariantsDocument, { input: original });
                await awaitRunningJobs(adminClient);
            }
            const restored = await shopClient.query(searchProductsShopDocument, {
                input: { groupByProduct: false, inStock: false },
            });
            expect(restored.search.totalItems).toBe(outOfStockIds.length);
        });

        // #2908 — sending an unchanged trackInventory does not reindex the Store
        it('does not signal a trackInventory change when the value is unchanged', async () => {
            const events: StoreStockSettingsEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(StoreStockSettingsEvent)
                .subscribe(e => events.push(e));
            try {
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: true },
                });
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: false },
                });
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: true },
                });
                await awaitRunningJobs(adminClient);
                expect(events.map(e => e.changed)).toEqual([['trackInventory'], ['trackInventory']]);
                expect(events.map(e => e.store.trackInventory)).toEqual([false, true]);
            } finally {
                subscription.unsubscribe();
            }
        });

        // OSS-1299 — a Store's outOfStockThreshold decides whether the variants which use it
        // are in stock, so changing it reindexes the Store
        it('reindexes the Store when its outOfStockThreshold changes', async () => {
            const getVariantThresholdSettings = graphqlAdmin(`
                query SearchTestVariantThreshold($id: ID!) {
                    productVariant(id: $id) {
                        id
                        tracksInventory
                        useGlobalOutOfStockThreshold
                    }
                }
            `);
            const events: StoreStockSettingsEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(StoreStockSettingsEvent)
                .subscribe(e => events.push(e));
            const inStockIds = async () =>
                (
                    await shopClient.query(searchProductsShopDocument, {
                        input: { groupByProduct: false, inStock: true, take: 100 },
                    })
                ).search.items.map(i => i.productVariantId);
            const before = await inStockIds();
            // Higher than any stock on hand, so exactly the in-stock variants which are tracked
            // and use the Store's threshold drop out of stock.
            const keptInStock: string[] = [];
            for (const id of before) {
                const { productVariant } = await adminClient.query(getVariantThresholdSettings, { id });
                if (!productVariant!.tracksInventory || !productVariant!.useGlobalOutOfStockThreshold) {
                    keptInStock.push(id);
                }
            }
            expect(keptInStock.length).toBeLessThan(before.length);
            try {
                // Unchanged: no event.
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', outOfStockThreshold: 0 },
                });
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', outOfStockThreshold: 100_000 },
                });
                await awaitRunningJobs(adminClient);
                expect(events.map(e => e.changed)).toEqual([['outOfStockThreshold']]);
                expect((await inStockIds()).sort()).toEqual(keptInStock.sort());
            } finally {
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', outOfStockThreshold: 0 },
                });
                await awaitRunningJobs(adminClient);
                subscription.unsubscribe();
            }
            expect((await inStockIds()).sort()).toEqual(before.sort());
        });

        // OSS-1299 — one update which changes both settings fires one event listing both
        it('signals both settings in one event when one update changes both', async () => {
            const events: StoreStockSettingsEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(StoreStockSettingsEvent)
                .subscribe(e => events.push(e));
            try {
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: false, outOfStockThreshold: 5 },
                });
                await awaitRunningJobs(adminClient);
                expect(events.map(e => e.changed)).toEqual([['trackInventory', 'outOfStockThreshold']]);
            } finally {
                await adminClient.query(updateStoreDocument, {
                    input: { id: 'T_1', trackInventory: true, outOfStockThreshold: 0 },
                });
                await awaitRunningJobs(adminClient);
                subscription.unsubscribe();
            }
        });
    });

    // A reindex job enqueued in the default Store gets the full Store, Market and SalesChannel
    // rows rather than only their serialized columns
    describe('reindex job from the default Store', () => {
        it('runs with the full rows of the default Store', async () => {
            await awaitRunningJobs(adminClient);
            // The indexer reads the Stores of the variants with the job's context before it
            // switches the context to each of those Stores
            const channelAssignmentService = server.app.get(ChannelAssignmentService);
            const seen: Array<Record<string, unknown>> = [];
            const getStoreIdsOfMembers =
                channelAssignmentService.getStoreIdsOfMembers.bind(channelAssignmentService);
            const spy = vi
                .spyOn(channelAssignmentService, 'getStoreIdsOfMembers')
                .mockImplementation((ctx: any, ...args: any[]) => {
                    seen.push({
                        isGlobal: ctx.isGlobal,
                        storeCode: ctx.store?.code,
                        poolCode: ctx.pool?.code,
                        salesChannelToken: ctx.salesChannel?.token,
                    });
                    return (getStoreIdsOfMembers as any)(ctx, ...args);
                });
            try {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.query(reindexDocument);
                await awaitRunningJobs(adminClient);
            } finally {
                spy.mockRestore();
            }

            expect(seen.length).toBeGreaterThan(0);
            expect(seen[0]).toEqual({
                isGlobal: false,
                storeCode: DEFAULT_STORE_CODE,
                poolCode: 'default',
                salesChannelToken: E2E_DEFAULT_CHANNEL_TOKEN,
            });
        });
    });

    describe('admin api', () => {
        it('group by product', () => testGroupByProduct(testProductsAdmin));

        it('no grouping', () => testNoGrouping(testProductsAdmin));

        it('matches search term', () => testMatchSearchTerm(testProductsAdmin));

        it('matches partial search term', () => testMatchPartialSearchTerm(testProductsAdmin));

        it('matches by facetId with AND operator', () => testMatchFacetIdsAnd(testProductsAdmin));

        it('matches by facetId with OR operator', () => testMatchFacetIdsOr(testProductsAdmin));

        it('matches by FacetValueFilters AND', () => testMatchFacetValueFiltersAnd(testProductsAdmin));

        it('matches by FacetValueFilters OR', () => testMatchFacetValueFiltersOr(testProductsAdmin));

        it('matches by FacetValueFilters OR and AND', () =>
            testMatchFacetValueFiltersOrWithAnd(testProductsAdmin));

        it('matches by FacetValueFilters with facetId OR operator', () =>
            testMatchFacetValueFiltersWithFacetIdsOr(testProductsAdmin));

        it('matches by FacetValueFilters with facetId AND operator', () =>
            testMatchFacetValueFiltersWithFacetIdsAnd(testProductsAdmin));

        it('matches by collectionId', () => testMatchCollectionId(testProductsAdmin));

        it('matches by collectionSlug', () => testMatchCollectionSlug(testProductsAdmin));

        it('matches by multiple collectionIds', () => testMatchCollectionIds(testProductsAdmin));

        it('matches by multiple collectionSlugs', () => testMatchCollectionSlugs(testProductsAdmin));

        it('handles collectionIds edge cases', () => testCollectionIdsEdgeCases(testProductsAdmin));

        it('handles collectionSlugs edge cases', () => testCollectionSlugsEdgeCases(testProductsAdmin));

        it('single prices', () => testSinglePrices(adminClient));

        it('price ranges', () => testPriceRanges(adminClient));

        it('sort name with grouping', () => testSortingWithGrouping(testProductsAdmin, 'name'));

        it('sort price with grouping', () => testSortingWithGrouping(testProductsAdmin, 'price'));

        it('sort name without grouping', () => testSortingNoGrouping(testProductsAdmin, 'name'));

        it('sort price without grouping', () => testSortingNoGrouping(testProductsAdmin, 'price'));

        it('sorts by relevance when sort is an empty object', () =>
            testRelevanceSortingWithEmptySortObject(testProductsAdmin));

        describe('updating the index', () => {
            it('updates index when ProductVariants are changed', async () => {
                await awaitRunningJobs(adminClient);
                const { search } = await testProductsAdmin({ term: 'drive', groupByProduct: false });
                expect(search.items.map(i => i.sku)).toEqual([
                    'IHD455T1',
                    'IHD455T2',
                    'IHD455T3',
                    'IHD455T4',
                    'IHD455T6',
                ]);

                await adminClient.query(updateProductVariantsDocument, {
                    input: search.items.map(i => ({
                        id: i.productVariantId,
                        sku: i.sku + '_updated',
                    })),
                });

                await awaitRunningJobs(adminClient);
                const { search: search2 } = await testProductsAdmin({
                    term: 'drive',
                    groupByProduct: false,
                });

                expect(search2.items.map(i => i.sku)).toEqual([
                    'IHD455T1_updated',
                    'IHD455T2_updated',
                    'IHD455T3_updated',
                    'IHD455T4_updated',
                    'IHD455T6_updated',
                ]);
            });

            it('updates index when ProductVariants are deleted', async () => {
                await awaitRunningJobs(adminClient);
                const { search } = await testProductsAdmin({ term: 'drive', groupByProduct: false });

                const variantToDelete = search.items[0];
                expect(variantToDelete.sku).toBe('IHD455T1_updated');

                await adminClient.query(deleteProductVariantDocument, {
                    id: variantToDelete.productVariantId,
                });

                await awaitRunningJobs(adminClient);
                const { search: search2 } = await testProductsAdmin({
                    term: 'drive',
                    groupByProduct: false,
                });

                expect(search2.items.map(i => i.sku)).toEqual([
                    'IHD455T2_updated',
                    'IHD455T3_updated',
                    'IHD455T4_updated',
                    'IHD455T6_updated',
                ]);
            });

            it('updates index when a Product is changed', async () => {
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_1',
                        facetValueIds: [],
                    },
                });
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({
                    facetValueFilters: [{ and: 'T_2' }],
                    groupByProduct: true,
                });
                expect(result.search.items.map(i => i.productName)).toEqual([
                    'Curvy Monitor',
                    'Gaming PC',
                    'Hard Drive',
                    'Clacky Keyboard',
                    'USB Cable',
                ]);
            });

            it('updates index when a Product is deleted', async () => {
                const { search } = await testProductsAdmin({
                    facetValueFilters: [{ and: 'T_2' }],
                    groupByProduct: true,
                });
                expect(search.items.map(i => i.productId)).toEqual(['T_2', 'T_3', 'T_4', 'T_5', 'T_6']);
                await adminClient.query(deleteProductDocument, {
                    id: 'T_5',
                });
                await awaitRunningJobs(adminClient);
                const { search: search2 } = await testProductsAdmin({
                    facetValueFilters: [{ and: 'T_2' }],
                    groupByProduct: true,
                });
                expect(search2.items.map(i => i.productId)).toEqual(['T_2', 'T_3', 'T_4', 'T_6']);
            });

            it('updates index when a Collection is changed', async () => {
                await adminClient.query(updateCollectionDocument, {
                    input: {
                        id: 'T_2',
                        filters: [
                            {
                                code: facetValueCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'facetValueIds',
                                        value: '["T_4"]',
                                    },
                                    {
                                        name: 'containsAny',
                                        value: 'false',
                                    },
                                ],
                            },
                        ],
                    },
                });
                await awaitRunningJobs(adminClient);
                // add an additional check for the collection filters to update
                await awaitRunningJobs(adminClient);
                const result1 = await testProductsAdmin({ collectionId: 'T_2', groupByProduct: true });

                expect(result1.search.items.map(i => i.productName)).toEqual([
                    'Road Bike',
                    'Skipping Rope',
                    'Boxing Gloves',
                    'Tent',
                    'Cruiser Skateboard',
                    'Football',
                    'Running Shoe',
                ]);

                const result2 = await testProductsAdmin({ collectionSlug: 'plants', groupByProduct: true });

                expect(result2.search.items.map(i => i.productName)).toEqual([
                    'Road Bike',
                    'Skipping Rope',
                    'Boxing Gloves',
                    'Tent',
                    'Cruiser Skateboard',
                    'Football',
                    'Running Shoe',
                ]);
            }, 10000);

            it('updates index when a Collection created', async () => {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Photo',
                                description: '',
                                slug: 'photo',
                            },
                        ],
                        filters: [
                            {
                                code: facetValueCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'facetValueIds',
                                        value: '["T_3"]',
                                    },
                                    {
                                        name: 'containsAny',
                                        value: 'false',
                                    },
                                ],
                            },
                        ],
                    },
                });
                await awaitRunningJobs(adminClient);
                // add an additional check for the collection filters to update
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({
                    collectionId: createCollection.id,
                    groupByProduct: true,
                });
                expect(result.search.items.map(i => i.productName)).toEqual([
                    'Instant Camera',
                    'Camera Lens',
                    'Tripod',
                    'Slr Camera',
                ]);
            });

            // #5673 — updates affecting more than 50 variants must index all of them
            describe('updates affecting more than 50 variants', () => {
                const variantCount = 60;
                let productId: string;
                const variantIds: string[] = [];

                beforeAll(async () => {
                    const { createProduct } = await adminClient.query(createProductDocument, {
                        input: {
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Bulk product',
                                    slug: 'bulk-product',
                                    description: '',
                                },
                            ],
                        },
                    });
                    productId = createProduct.id;
                    const { createProductOptionGroup } = await adminClient.query(
                        createProductOptionGroupDocument,
                        {
                            input: {
                                code: 'bulk',
                                translations: [{ languageCode: LanguageCode.en, name: 'Bulk' }],
                                options: Array.from({ length: variantCount }, (_, i) => ({
                                    code: `bulk-${i}`,
                                    translations: [{ languageCode: LanguageCode.en, name: `${i}` }],
                                })),
                            },
                        },
                    );
                    await adminClient.query(addOptionGroupToProductDocument, {
                        productId,
                        optionGroupId: createProductOptionGroup.id,
                    });
                    // Create the variants in two calls, so that each update-scope job
                    // holds fewer than 50 variants and the initial index is complete.
                    const half = variantCount / 2;
                    for (const options of [
                        createProductOptionGroup.options.slice(0, half),
                        createProductOptionGroup.options.slice(half),
                    ]) {
                        const { createProductVariants } = await adminClient.query(
                            createProductVariantsDocument,
                            {
                                input: options.map(option => ({
                                    productId,
                                    sku: `BULK${option.name}`,
                                    price: 100,
                                    optionIds: [option.id],
                                    translations: [
                                        {
                                            languageCode: LanguageCode.en,
                                            name: `Bulk variant ${option.name}`,
                                        },
                                    ],
                                })),
                            },
                        );
                        variantIds.push(...createProductVariants.map(v => v!.id));
                    }
                    await awaitRunningJobs(adminClient);
                }, TEST_SETUP_TIMEOUT_MS);

                afterAll(async () => {
                    await adminClient.query(deleteProductDocument, { id: productId });
                    await awaitRunningJobs(adminClient);
                });

                it('updates index for all variants when a Collection with more than 50 variants is created', async () => {
                    const { createCollection } = await adminClient.query(createCollectionDocument, {
                        input: {
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Bulk',
                                    description: '',
                                    slug: 'bulk',
                                },
                            ],
                            filters: [
                                {
                                    code: variantNameCollectionFilter.code,
                                    arguments: [
                                        { name: 'operator', value: 'contains' },
                                        { name: 'term', value: 'Bulk variant' },
                                    ],
                                },
                            ],
                        },
                    });
                    await awaitRunningJobs(adminClient);
                    // add an additional check for the collection filters to update
                    await awaitRunningJobs(adminClient);

                    const result = await testProductsAdmin({
                        collectionId: createCollection.id,
                        groupByProduct: false,
                    });
                    expect(result.search.totalItems).toBe(variantCount);
                });

                it('updates index for all variants of a single updateProductVariants call', async () => {
                    await adminClient.query(updateProductVariantsDocument, {
                        input: variantIds.map((id, i) => ({ id, sku: `BULKUPDATED${i}` })),
                    });
                    await awaitRunningJobs(adminClient);

                    const result = await testProductsAdmin({ term: 'BULKUPDATED', groupByProduct: false });
                    expect(result.search.totalItems).toBe(variantCount);
                });

                it('updates index for all variants when a Product with more than 50 variants is disabled', async () => {
                    const before = await testProductsShop({ term: 'Bulk variant', groupByProduct: false });
                    expect(before.search.totalItems).toBe(variantCount);

                    await adminClient.query(updateProductDocument, {
                        input: { id: productId, enabled: false },
                    });
                    await awaitRunningJobs(adminClient);

                    const after = await testProductsShop({ term: 'Bulk variant', groupByProduct: false });
                    expect(after.search.totalItems).toBe(0);
                });
            });

            it('updates index when a taxRate is changed', async () => {
                await adminClient.query(updateTaxRateDocument, {
                    input: {
                        // The default Market's defaultTaxZone is Europe (id 2) and the id of the standard TaxRate
                        // to Europe is 2.
                        id: 'T_2',
                        value: 50,
                    },
                });
                await awaitRunningJobs(adminClient);
                const result = await adminClient.query(searchGetPricesDocument, {
                    input: {
                        groupByProduct: true,
                        term: 'laptop',
                    },
                });
                expect(result.search.items).toEqual([
                    {
                        price: { min: 129900, max: 229900 },
                        priceWithTax: { min: 194850, max: 344850 },
                    },
                ]);
            });

            describe('asset changes', () => {
                function searchForLaptop() {
                    return adminClient.query(searchGetAssetsDocument, {
                        input: {
                            term: 'laptop',
                            take: 1,
                        },
                    });
                }

                it('updates index when asset focalPoint is changed', async () => {
                    const { search: search1 } = await searchForLaptop();

                    expect(search1.items[0].productAsset!.id).toBe('T_1');
                    expect(search1.items[0].productAsset!.focalPoint).toBeNull();

                    await adminClient.query(updateAssetDocument, {
                        input: {
                            id: 'T_1',
                            focalPoint: {
                                x: 0.42,
                                y: 0.42,
                            },
                        },
                    });

                    await awaitRunningJobs(adminClient);

                    const { search: search2 } = await searchForLaptop();

                    expect(search2.items[0].productAsset!.id).toBe('T_1');
                    expect(search2.items[0].productAsset!.focalPoint).toEqual({ x: 0.42, y: 0.42 });
                });

                it('updates index when asset deleted', async () => {
                    const { search: search1 } = await searchForLaptop();

                    const assetId = search1.items[0].productAsset?.id;
                    expect(assetId).toBeTruthy();

                    await adminClient.query(deleteAssetDocument, {
                        input: {
                            assetId: assetId!,
                            force: true,
                        },
                    });

                    await awaitRunningJobs(adminClient);

                    const { search: search2 } = await searchForLaptop();

                    expect(search2.items[0].productAsset).toBeNull();
                });

                it('updates index when asset is added to a ProductVariant', async () => {
                    const { search: search1 } = await searchForLaptop();

                    expect(search1.items[0].productVariantAsset).toBeNull();

                    await adminClient.query(updateProductVariantsDocument, {
                        input: search1.items.map(item => ({
                            id: item.productVariantId,
                            featuredAssetId: 'T_2',
                        })),
                    });

                    await awaitRunningJobs(adminClient);

                    const { search: search2 } = await searchForLaptop();

                    expect(search2.items[0].productVariantAsset!.id).toBe('T_2');
                });
            });

            it('does not include deleted ProductVariants in index', async () => {
                const { search: s1 } = await testProductsAdmin({
                    term: 'hard drive',
                    groupByProduct: false,
                });

                await adminClient.query(deleteProductVariantDocument, {
                    id: s1.items[0].productVariantId,
                });

                await awaitRunningJobs(adminClient);

                const { search } = await adminClient.query(searchGetPricesDocument, {
                    input: { term: 'hard drive', groupByProduct: true },
                });
                expect(search.items[0].price).toEqual({
                    min: 7896,
                    max: 13435,
                });
            });

            it('returns enabled field when not grouped', async () => {
                const result = await testProductsAdmin({ groupByProduct: false, take: 3 });
                expect(result.search.items.map(pick(['productVariantId', 'enabled']))).toEqual([
                    { productVariantId: 'T_1', enabled: true },
                    { productVariantId: 'T_2', enabled: true },
                    { productVariantId: 'T_3', enabled: false },
                ]);
            });

            it('when grouped, enabled is true if at least one variant is enabled', async () => {
                await adminClient.query(updateProductVariantsDocument, {
                    input: [
                        { id: 'T_1', enabled: false },
                        { id: 'T_2', enabled: false },
                    ],
                });
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ groupByProduct: true, take: 3 });
                expect(result.search.items.map(pick(['productId', 'enabled']))).toEqual([
                    { productId: 'T_1', enabled: true },
                    { productId: 'T_2', enabled: true },
                    { productId: 'T_3', enabled: true },
                ]);
            });

            it('when grouped, enabled is false if all variants are disabled', async () => {
                await adminClient.query(updateProductVariantsDocument, {
                    input: [{ id: 'T_4', enabled: false }],
                });
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ groupByProduct: true, take: 3 });
                expect(result.search.items.map(pick(['productId', 'enabled']))).toEqual([
                    { productId: 'T_1', enabled: false },
                    { productId: 'T_2', enabled: true },
                    { productId: 'T_3', enabled: true },
                ]);
            });

            it('when grouped, enabled is false if product is disabled', async () => {
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_3',
                        enabled: false,
                    },
                });
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ groupByProduct: true, take: 3 });
                expect(result.search.items.map(pick(['productId', 'enabled']))).toEqual([
                    { productId: 'T_1', enabled: false },
                    { productId: 'T_2', enabled: true },
                    { productId: 'T_3', enabled: false },
                ]);
            });

            // https://github.com/vendurehq/vendure/issues/295
            it('enabled status survives reindex', async () => {
                await adminClient.query(reindexDocument);

                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ groupByProduct: true, take: 3 });
                expect(result.search.items.map(pick(['productId', 'enabled']))).toEqual([
                    { productId: 'T_1', enabled: false },
                    { productId: 'T_2', enabled: true },
                    { productId: 'T_3', enabled: false },
                ]);
            });

            // https://github.com/vendurehq/vendure/issues/1482
            it('price range omits disabled variant', async () => {
                const result1 = await shopClient.query(searchGetPricesShopDocument, {
                    input: {
                        groupByProduct: true,
                        term: 'monitor',
                        take: 3,
                    },
                });
                expect(result1.search.items).toEqual([
                    {
                        price: { min: 14374, max: 16994 },
                        priceWithTax: { min: 21561, max: 25491 },
                    },
                ]);
                await adminClient.query(updateProductVariantsDocument, {
                    input: [{ id: 'T_5', enabled: false }],
                });
                await awaitRunningJobs(adminClient);

                const result2 = await shopClient.query(searchGetPricesShopDocument, {
                    input: {
                        groupByProduct: true,
                        term: 'monitor',
                        take: 3,
                    },
                });
                expect(result2.search.items).toEqual([
                    {
                        price: { min: 16994, max: 16994 },
                        priceWithTax: { min: 25491, max: 25491 },
                    },
                ]);
            });

            // https://github.com/vendurehq/vendure/issues/745
            it('very long Product descriptions no not cause indexing to fail', async () => {
                // We generate this long string out of random chars because Postgres uses compression
                // when storing the string value, so e.g. a long series of a single character will not
                // reproduce the error.
                const description = Array.from({ length: 220 })
                    .map(() => Math.random().toString(36))
                    .join(' ');

                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Very long description aabbccdd',
                                slug: 'very-long-description',
                                description,
                            },
                        ],
                    },
                });
                await adminClient.query(createProductVariantsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: 'VLD01',
                            price: 100,
                            translations: [
                                { languageCode: LanguageCode.en, name: 'Very long description variant' },
                            ],
                        },
                    ],
                });
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ term: 'aabbccdd' });
                expect(result.search.items.map(i => i.productName)).toEqual([
                    'Very long description aabbccdd',
                ]);
                await adminClient.query(deleteProductDocument, {
                    id: createProduct.id,
                });
            });

            // https://github.com/vendurehq/vendure/issues/5367
            it('very long multibyte Product descriptions do not cause indexing to fail', async () => {
                // Random Hebrew letters: 2 bytes per char in UTF-8, and random so that
                // Postgres compression does not shrink the index tuple below the limit.
                const description = Array.from({ length: 3000 })
                    .map(() => String.fromCharCode(0x05d0 + Math.floor(Math.random() * 27)))
                    .join('');

                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Very long multibyte description eeffgghh',
                                slug: 'very-long-multibyte-description',
                                description,
                            },
                        ],
                    },
                });
                await adminClient.query(createProductVariantsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: 'VLMD01',
                            price: 100,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Very long multibyte description variant',
                                },
                            ],
                        },
                    ],
                });
                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ term: 'eeffgghh' });
                expect(result.search.items.map(i => i.productName)).toEqual([
                    'Very long multibyte description eeffgghh',
                ]);
                await adminClient.query(deleteProductDocument, {
                    id: createProduct.id,
                });
            });
        });

        // https://github.com/vendurehq/vendure/issues/609
        describe('Synthetic index items', () => {
            let createdProductId: string;

            it('creates synthetic index item for Product with no variants', async () => {
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        facetValueIds: ['T_1'],
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Strawberry cheesecake',
                                slug: 'strawberry-cheesecake',
                                description: 'A yummy dessert',
                            },
                        ],
                    },
                });

                await awaitRunningJobs(adminClient);
                const result = await testProductsAdmin({ groupByProduct: true, term: 'strawberry' });
                expect(
                    result.search.items.map(
                        pick([
                            'productId',
                            'enabled',
                            'productName',
                            'productVariantName',
                            'slug',
                            'description',
                        ]),
                    ),
                ).toEqual([
                    {
                        productId: createProduct.id,
                        enabled: false,
                        productName: 'Strawberry cheesecake',
                        productVariantName: 'Strawberry cheesecake',
                        slug: 'strawberry-cheesecake',
                        description: 'A yummy dessert',
                    },
                ]);
                createdProductId = createProduct.id;
            });

            it('removes synthetic index item once a variant is created', async () => {
                await adminClient.query(createProductVariantsDocument, {
                    input: [
                        {
                            productId: createdProductId,
                            sku: 'SC01',
                            price: 1399,
                            translations: [
                                { languageCode: LanguageCode.en, name: 'Strawberry Cheesecake Pie' },
                            ],
                        },
                    ],
                });
                await awaitRunningJobs(adminClient);

                const result = await testProductsAdmin({ groupByProduct: false, term: 'strawberry' });
                expect(result.search.items.map(pick(['productVariantName']))).toEqual([
                    { productVariantName: 'Strawberry Cheesecake Pie' },
                ]);
            });
        });

        // https://github.com/vendurehq/vendure/issues/4805
        describe('duplicate index writes', () => {
            async function getFailedJobsCount(): Promise<number> {
                const { jobs } = await adminClient.query(getRunningJobsDocument, {
                    options: { filter: { state: { eq: JobState.FAILED } } },
                });
                return jobs.totalItems;
            }

            it('indexes a second Product with no variants without failing the update job', async () => {
                const failedJobsBefore = await getFailedJobsCount();
                await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Bread pudding',
                                slug: 'bread-pudding',
                                description: 'A variant-less product',
                            },
                        ],
                    },
                });
                await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Rice pudding',
                                slug: 'rice-pudding',
                                description: 'Another variant-less product',
                            },
                        ],
                    },
                });
                await awaitRunningJobs(adminClient);

                const failedJobsAfter = await getFailedJobsCount();
                const result = await testProductsAdmin({ groupByProduct: true, term: 'pudding' });
                expect(failedJobsAfter - failedJobsBefore).toBe(0);
                expect(result.search.items.map(i => i.productName)).toContain('Rice pudding');
            });

            it('reindex converges to identical results when run twice', async () => {
                const byVariantId = (
                    items: Array<{ productVariantId: string; productId: string }>,
                ): Array<{ productVariantId: string; productId: string }> =>
                    [...items].sort(
                        (a, b) =>
                            a.productVariantId.localeCompare(b.productVariantId) ||
                            a.productId.localeCompare(b.productId),
                    );

                await adminClient.query(reindexDocument);
                await awaitRunningJobs(adminClient);
                const firstResult = await testProductsAdmin({ groupByProduct: false, take: 100 });

                await adminClient.query(reindexDocument);
                await awaitRunningJobs(adminClient);
                const secondResult = await testProductsAdmin({ groupByProduct: false, take: 100 });

                expect(secondResult.search.totalItems).toBe(firstResult.search.totalItems);
                expect(byVariantId(secondResult.search.items)).toEqual(byVariantId(firstResult.search.items));
            });
        });

        describe('Store handling', () => {
            const SECOND_STORE_TOKEN = 'second-store-token';
            let secondStore: { id: string; token: string };

            beforeAll(async () => {
                // A Store can only offer languages which the GlobalSettings make available
                await adminClient.query(updateGlobalSettingsDocument, {
                    input: { availableLanguages: [LanguageCode.en, LanguageCode.de, LanguageCode.zh] },
                });
                const { storeId, token } = await createStore(adminClient, {
                    code: 'second-store',
                    token: SECOND_STORE_TOKEN,
                    defaultLanguageCode: LanguageCode.en,
                    availableLanguageCodes: [LanguageCode.en, LanguageCode.de, LanguageCode.zh],
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: 'T_1',
                });
                secondStore = { id: storeId, token };
            });

            it('list product in Store', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await listProducts(secondStore.id, ['T_1', 'T_2']);
                await awaitRunningJobs(adminClient);

                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                const { search } = await testProductsAdmin({ groupByProduct: true });
                expect(search.items.map(i => i.productId)).toEqual(['T_1', 'T_2']);
            }, 10000);

            it('unlisting product from Store', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await listProducts(secondStore.id, ['T_2'], StoreListingStatus.NOT_LISTED);
                await awaitRunningJobs(adminClient);

                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                const { search } = await testProductsAdmin({ groupByProduct: true });
                expect(search.items.map(i => i.productId)).toEqual(['T_1']);
            }, 10000);

            it('list product variant in Store', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await listVariants(secondStore.id, ['T_10', 'T_15']);
                await awaitRunningJobs(adminClient);

                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);

                const { search: searchGrouped } = await testProductsAdmin({ groupByProduct: true });
                expect(searchGrouped.items.map(i => i.productId)).toEqual(['T_1', 'T_3', 'T_4']);

                const { search: searchUngrouped } = await testProductsAdmin({ groupByProduct: false });
                expect(searchUngrouped.items.map(i => i.productVariantId)).toEqual([
                    'T_1',
                    'T_2',
                    'T_3',
                    'T_4',
                    'T_10',
                    'T_15',
                ]);
            }, 10000);

            it('unlisting product variant from Store', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await listVariants(secondStore.id, ['T_1', 'T_15'], StoreListingStatus.NOT_LISTED);
                await awaitRunningJobs(adminClient);

                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);

                const { search: searchGrouped } = await testProductsAdmin({ groupByProduct: true });
                expect(searchGrouped.items.map(i => i.productId)).toEqual(['T_1', 'T_3']);

                const { search: searchUngrouped } = await testProductsAdmin({ groupByProduct: false });
                expect(searchUngrouped.items.map(i => i.productVariantId)).toEqual([
                    'T_2',
                    'T_3',
                    'T_4',
                    'T_10',
                ]);
            }, 10000);

            it('updating product affects current Store', async () => {
                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_3',
                        enabled: true,
                        translations: [{ languageCode: LanguageCode.en, name: 'xyz' }],
                    },
                });

                await awaitRunningJobs(adminClient);

                const { search: searchGrouped } = await testProductsAdmin({
                    groupByProduct: true,
                    term: 'xyz',
                });
                expect(searchGrouped.items.map(i => i.productName)).toEqual(['xyz']);
            });

            it('updating product affects other Stores', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { search: searchGrouped } = await testProductsAdmin({
                    groupByProduct: true,
                    term: 'xyz',
                });
                expect(searchGrouped.items.map(i => i.productName)).toEqual(['xyz']);
            });

            // https://github.com/vendurehq/vendure/issues/896
            it('unlisting from Store with multiple languages', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_4',
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'product en',
                                slug: 'product-en',
                                description: 'en',
                            },
                            {
                                languageCode: LanguageCode.de,
                                name: 'product de',
                                slug: 'product-de',
                                description: 'de',
                            },
                        ],
                    },
                });

                await listProducts(secondStore.id, ['T_4']);
                await awaitRunningJobs(adminClient);

                async function searchSecondStoreForDEProduct() {
                    adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                    const { search } = await adminClient.query(
                        searchProductsAdminDocument,
                        {
                            input: { term: 'product', groupByProduct: true },
                        },
                        { languageCode: LanguageCode.de },
                    );
                    return search;
                }

                const search1 = await searchSecondStoreForDEProduct();
                expect(search1.items.map(i => i.productName)).toEqual(['product de']);

                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await listProducts(secondStore.id, ['T_4'], StoreListingStatus.NOT_LISTED);
                await awaitRunningJobs(adminClient);

                const search2 = await searchSecondStoreForDEProduct();
                expect(search2.items.map(i => i.productName)).toEqual([]);
            });

            // https://github.com/vendurehq/vendure/issues/5979
            it('updating product from a Store without a language updates that language in other Stores', async () => {
                // The default Store offers only en here; the second Store also offers de.
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'lamp en',
                                slug: 'lamp-en',
                                description: '',
                            },
                            {
                                languageCode: LanguageCode.de,
                                name: 'lamp de',
                                slug: 'lamp-de',
                                description: '',
                            },
                        ],
                    },
                });
                await adminClient.query(createProductVariantsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: 'LAMP01',
                            price: 100,
                            translations: [{ languageCode: LanguageCode.en, name: 'lamp variant' }],
                        },
                    ],
                });
                try {
                    await listProducts(secondStore.id, [createProduct.id]);
                    await awaitRunningJobs(adminClient);

                    await adminClient.query(updateProductDocument, {
                        input: {
                            id: createProduct.id,
                            translations: [{ languageCode: LanguageCode.de, name: 'lamp de updated' }],
                        },
                    });
                    await awaitRunningJobs(adminClient);

                    adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                    const { search } = await adminClient.query(
                        searchProductsAdminDocument,
                        { input: { term: 'lamp', groupByProduct: true } },
                        { languageCode: LanguageCode.de },
                    );
                    expect(search.items.map(i => i.productName)).toEqual(['lamp de updated']);
                } finally {
                    // The later language tests list every product of the default Store.
                    adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                    await adminClient.query(deleteProductDocument, { id: createProduct.id });
                    await awaitRunningJobs(adminClient);
                }
            });
        });

        describe('multiple language handling', () => {
            beforeAll(async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

                const { store } = await adminClient.query(getDefaultMarketDocument, { id: 'T_1' });
                await adminClient.query(updateMarketDocument, {
                    input: {
                        id: store!.defaultMarket.id,
                        availableLanguageCodes: [LanguageCode.en, LanguageCode.de, LanguageCode.zh],
                    },
                });

                const { updateProduct } = await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_1',
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Laptop en',
                                slug: 'laptop-slug-en',
                                description: 'Laptop description en',
                            },
                            {
                                languageCode: LanguageCode.de,
                                name: 'Laptop de',
                                slug: 'laptop-slug-de',
                                description: 'Laptop description de',
                            },
                            {
                                languageCode: LanguageCode.zh,
                                name: 'Laptop zh',
                                slug: 'laptop-slug-zh',
                                description: 'Laptop description zh',
                            },
                        ],
                    },
                });

                expect(updateProduct.variants.length).toEqual(4);

                await adminClient.query(updateProductVariantsDocument, {
                    input: [
                        {
                            id: updateProduct.variants[0].id,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Laptop variant T_1 en',
                                },
                                {
                                    languageCode: LanguageCode.de,
                                    name: 'Laptop variant T_1 de',
                                },
                                {
                                    languageCode: LanguageCode.zh,
                                    name: 'Laptop variant T_1 zh',
                                },
                            ],
                        },
                        {
                            id: updateProduct.variants[1].id,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Laptop variant T_2 en',
                                },
                                {
                                    languageCode: LanguageCode.de,
                                    name: 'Laptop variant T_2 de',
                                },
                            ],
                        },
                        {
                            id: updateProduct.variants[2].id,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Laptop variant T_3 en',
                                },
                                {
                                    languageCode: LanguageCode.zh,
                                    name: 'Laptop variant T_3 zh',
                                },
                            ],
                        },
                        {
                            id: updateProduct.variants[3].id,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Laptop variant T_4 en',
                                },
                            ],
                        },
                    ],
                });

                await awaitRunningJobs(adminClient);
            });

            describe('search products', () => {
                function searchInLanguage(languageCode: LanguageCode) {
                    return adminClient.query(
                        searchProductsAdminDocument,
                        {
                            input: {
                                take: 100,
                            },
                        },
                        {
                            languageCode,
                        },
                    );
                }

                it('fallbacks to default language en', async () => {
                    const { search } = await searchInLanguage(LanguageCode.af);

                    const laptopVariants = search.items.filter(i => i.productId === 'T_1');
                    expect(laptopVariants.length).toEqual(4);

                    const laptopVariantT1 = laptopVariants.find(i => i.productVariantId === 'T_1');
                    expect(laptopVariantT1?.productVariantName).toEqual('Laptop variant T_1 en');
                    expect(laptopVariantT1?.productName).toEqual('Laptop en');
                    expect(laptopVariantT1?.slug).toEqual('laptop-slug-en');
                    expect(laptopVariantT1?.description).toEqual('Laptop description en');

                    const laptopVariantT2 = laptopVariants.find(i => i.productVariantId === 'T_2');
                    expect(laptopVariantT2?.productVariantName).toEqual('Laptop variant T_2 en');
                    expect(laptopVariantT2?.productName).toEqual('Laptop en');
                    expect(laptopVariantT2?.slug).toEqual('laptop-slug-en');
                    expect(laptopVariantT2?.description).toEqual('Laptop description en');

                    const laptopVariantT3 = laptopVariants.find(i => i.productVariantId === 'T_3');
                    expect(laptopVariantT3?.productVariantName).toEqual('Laptop variant T_3 en');
                    expect(laptopVariantT3?.productName).toEqual('Laptop en');
                    expect(laptopVariantT3?.slug).toEqual('laptop-slug-en');
                    expect(laptopVariantT3?.description).toEqual('Laptop description en');

                    const laptopVariantT4 = laptopVariants.find(i => i.productVariantId === 'T_4');
                    expect(laptopVariantT4?.productVariantName).toEqual('Laptop variant T_4 en');
                    expect(laptopVariantT4?.productName).toEqual('Laptop en');
                    expect(laptopVariantT4?.slug).toEqual('laptop-slug-en');
                    expect(laptopVariantT4?.description).toEqual('Laptop description en');
                });

                it('indexes non-default language de when it is available language of Store', async () => {
                    const { search } = await searchInLanguage(LanguageCode.de);

                    const laptopVariants = search.items.filter(i => i.productId === 'T_1');
                    expect(laptopVariants.length).toEqual(4);

                    const laptopVariantT1 = laptopVariants.find(i => i.productVariantId === 'T_1');
                    expect(laptopVariantT1?.productVariantName).toEqual('Laptop variant T_1 de');
                    expect(laptopVariantT1?.productName).toEqual('Laptop de');
                    expect(laptopVariantT1?.slug).toEqual('laptop-slug-de');
                    expect(laptopVariantT1?.description).toEqual('Laptop description de');

                    const laptopVariantT2 = laptopVariants.find(i => i.productVariantId === 'T_2');
                    expect(laptopVariantT2?.productVariantName).toEqual('Laptop variant T_2 de');
                    expect(laptopVariantT2?.productName).toEqual('Laptop de');
                    expect(laptopVariantT2?.slug).toEqual('laptop-slug-de');
                    expect(laptopVariantT2?.description).toEqual('Laptop description de');

                    const laptopVariantT3 = laptopVariants.find(i => i.productVariantId === 'T_3');
                    expect(laptopVariantT3?.productVariantName).toEqual('Laptop variant T_3 en');
                    expect(laptopVariantT3?.productName).toEqual('Laptop de');
                    expect(laptopVariantT3?.slug).toEqual('laptop-slug-de');
                    expect(laptopVariantT3?.description).toEqual('Laptop description de');

                    const laptopVariantT4 = laptopVariants.find(i => i.productVariantId === 'T_4');
                    expect(laptopVariantT4?.productVariantName).toEqual('Laptop variant T_4 en');
                    expect(laptopVariantT4?.productName).toEqual('Laptop de');
                    expect(laptopVariantT4?.slug).toEqual('laptop-slug-de');
                    expect(laptopVariantT4?.description).toEqual('Laptop description de');
                });

                it('indexes non-default language zh when it is available language of Store', async () => {
                    const { search } = await searchInLanguage(LanguageCode.zh);

                    const laptopVariants = search.items.filter(i => i.productId === 'T_1');
                    expect(laptopVariants.length).toEqual(4);

                    const laptopVariantT1 = laptopVariants.find(i => i.productVariantId === 'T_1');
                    expect(laptopVariantT1?.productVariantName).toEqual('Laptop variant T_1 zh');
                    expect(laptopVariantT1?.productName).toEqual('Laptop zh');
                    expect(laptopVariantT1?.slug).toEqual('laptop-slug-zh');
                    expect(laptopVariantT1?.description).toEqual('Laptop description zh');

                    const laptopVariantT2 = laptopVariants.find(i => i.productVariantId === 'T_2');
                    expect(laptopVariantT2?.productVariantName).toEqual('Laptop variant T_2 en');
                    expect(laptopVariantT2?.productName).toEqual('Laptop zh');
                    expect(laptopVariantT2?.slug).toEqual('laptop-slug-zh');
                    expect(laptopVariantT2?.description).toEqual('Laptop description zh');

                    const laptopVariantT3 = laptopVariants.find(i => i.productVariantId === 'T_3');
                    expect(laptopVariantT3?.productVariantName).toEqual('Laptop variant T_3 zh');
                    expect(laptopVariantT3?.productName).toEqual('Laptop zh');
                    expect(laptopVariantT3?.slug).toEqual('laptop-slug-zh');
                    expect(laptopVariantT3?.description).toEqual('Laptop description zh');

                    const laptopVariantT4 = laptopVariants.find(i => i.productVariantId === 'T_4');
                    expect(laptopVariantT4?.productVariantName).toEqual('Laptop variant T_4 en');
                    expect(laptopVariantT4?.productName).toEqual('Laptop zh');
                    expect(laptopVariantT4?.slug).toEqual('laptop-slug-zh');
                    expect(laptopVariantT4?.description).toEqual('Laptop description zh');
                });
            });

            describe('search products grouped by product and sorted by name ASC', () => {
                function searchInLanguage(languageCode: LanguageCode) {
                    return adminClient.query(
                        searchProductsAdminDocument,
                        {
                            input: {
                                groupByProduct: true,
                                take: 100,
                                sort: {
                                    name: SortOrder.ASC,
                                },
                            },
                        },
                        {
                            languageCode,
                        },
                    );
                }

                // https://github.com/vendurehq/vendure/issues/1752
                // https://github.com/vendurehq/vendure/issues/1746
                it('fallbacks to default language en', async () => {
                    const { search } = await searchInLanguage(LanguageCode.af);

                    const productNames = [
                        'Bonsai Tree',
                        'Boxing Gloves',
                        'Camera Lens',
                        'Cruiser Skateboard',
                        'Curvy Monitor',
                        'Football',
                        'Instant Camera',
                        'Laptop en', // fallback language en
                        'Orchid',
                        'product en', // fallback language en
                        'Road Bike',
                        'Running Shoe',
                        'Skipping Rope',
                        'Slr Camera',
                        'Spiky Cactus',
                        'Strawberry cheesecake',
                        'Tent',
                        'Tripod',
                        'USB Cable',
                        // Gaming PC was renamed in en only
                        'xyz',
                        // Products without variants have no price, so they are sorted last
                        'Bread pudding',
                        'Rice pudding',
                    ];

                    expect(search.items.map(i => i.productName)).toEqual(productNames);
                });

                it('indexes non-default language de', async () => {
                    const { search } = await searchInLanguage(LanguageCode.de);

                    const productNames = [
                        'Bonsai Tree',
                        'Boxing Gloves',
                        'Camera Lens',
                        'Cruiser Skateboard',
                        'Curvy Monitor',
                        'Football',
                        'Instant Camera',
                        'Laptop de', // language de
                        'Orchid',
                        // Every language of a translation is indexed, whatever the Store's languages
                        'product de',
                        'Road Bike',
                        'Running Shoe',
                        'Skipping Rope',
                        'Slr Camera',
                        'Spiky Cactus',
                        'Strawberry cheesecake',
                        'Tent',
                        'Tripod',
                        'USB Cable',
                        // Gaming PC was renamed in en only
                        'xyz',
                        // Products without variants have no price, so they are sorted last
                        'Bread pudding',
                        'Rice pudding',
                    ];

                    expect(search.items.map(i => i.productName)).toEqual(productNames);
                });

                it('indexes non-default language zh', async () => {
                    const { search } = await searchInLanguage(LanguageCode.zh);

                    const productNames = [
                        'Bonsai Tree',
                        'Boxing Gloves',
                        'Camera Lens',
                        'Cruiser Skateboard',
                        'Curvy Monitor',
                        'Football',
                        'Instant Camera',
                        'Laptop zh', // language zh
                        'Orchid',
                        'product en', // fallback language en
                        'Road Bike',
                        'Running Shoe',
                        'Skipping Rope',
                        'Slr Camera',
                        'Spiky Cactus',
                        'Strawberry cheesecake',
                        'Tent',
                        'Tripod',
                        'USB Cable',
                        // Gaming PC was renamed in en only
                        'xyz',
                        // Products without variants have no price, so they are sorted last
                        'Bread pudding',
                        'Rice pudding',
                    ];

                    expect(search.items.map(i => i.productName)).toEqual(productNames);
                });
            });
        });

        // https://github.com/vendurehq/vendure/issues/1789
        describe('input escaping', () => {
            function search(term: string) {
                return adminClient.query(
                    searchProductsAdminDocument,
                    {
                        input: { take: 10, term },
                    },
                    {
                        languageCode: LanguageCode.en,
                    },
                );
            }
            it('correctly escapes "a & b"', async () => {
                const result = await search('laptop & camera');
                expect(result.search.items).toBeDefined();
            });

            it('correctly escapes other special chars', async () => {
                const result = await search('a : b ? * (c) ! "foo"');
                expect(result.search.items).toBeDefined();
            });

            it('correctly escapes mysql binary mode chars', async () => {
                expect((await search('foo+')).search.items).toBeDefined();
                expect((await search('foo-')).search.items).toBeDefined();
                expect((await search('foo<')).search.items).toBeDefined();
                expect((await search('foo>')).search.items).toBeDefined();
                expect((await search('foo*')).search.items).toBeDefined();
                expect((await search('foo~')).search.items).toBeDefined();
                expect((await search('foo@bar')).search.items).toBeDefined();
                expect((await search('foo + - *')).search.items).toBeDefined();
                expect((await search('foo + - bar')).search.items).toBeDefined();
            });
        });
    });

    // https://github.com/vendurehq/community-plugins/issues/1
    describe('multi-Store productInStock cache', () => {
        const STOCK_STORE_TOKEN = 'stock-test-store-token';
        let stockTestStoreId: string;
        let testProductId: string;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.asSuperAdmin();

            // Create a second Store for testing stock isolation
            const { storeId } = await createStore(adminClient, {
                code: 'stock-test-store',
                token: STOCK_STORE_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultTaxZoneId: 'T_2',
                defaultShippingZoneId: 'T_1',
            });
            stockTestStoreId = storeId;

            // Create a product with a variant that has stock in the default Store
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Stock Test Product',
                            slug: 'stock-test-product',
                            description: 'A product for testing multi-Store stock',
                        },
                    ],
                },
            });
            testProductId = createProduct.id;

            await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: testProductId,
                        sku: 'STOCK-TEST-1',
                        price: 1000,
                        stockOnHand: 100,
                        trackInventory: GlobalFlag.TRUE,
                        translations: [{ languageCode: LanguageCode.en, name: 'Stock Test Variant' }],
                    },
                ],
            });
            await awaitRunningJobs(adminClient);

            // List the product in the second Store (no stock location there)
            await listProducts(stockTestStoreId, [testProductId]);
            await awaitRunningJobs(adminClient);

            // Reindex the default Store first
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(reindexDocument);
            await awaitRunningJobs(adminClient);

            // Reindex the second Store
            adminClient.setSalesChannelToken(STOCK_STORE_TOKEN);
            await adminClient.query(reindexDocument);
            await awaitRunningJobs(adminClient);

            // Reset admin token after reindexing the second Store
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('product is inStock in default Store', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    term: 'Stock Test Product',
                    groupByProduct: true,
                    inStock: true,
                },
            });
            expect(result.search.items.map(i => i.productName)).toContain('Stock Test Product');
        });

        it('product is NOT inStock in second Store (no stock location)', async () => {
            shopClient.setSalesChannelToken(STOCK_STORE_TOKEN);
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    term: 'Stock Test Product',
                    groupByProduct: true,
                    inStock: true,
                },
            });
            expect(result.search.items.map(i => i.productName)).not.toContain('Stock Test Product');
        });

        it('product appears when filtering inStock: false in second Store', async () => {
            shopClient.setSalesChannelToken(STOCK_STORE_TOKEN);
            const result = await shopClient.query(searchProductsShopDocument, {
                input: {
                    term: 'Stock Test Product',
                    groupByProduct: true,
                    inStock: false,
                },
            });
            expect(result.search.items.map(i => i.productName)).toContain('Stock Test Product');
        });

        afterAll(() => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });
});
