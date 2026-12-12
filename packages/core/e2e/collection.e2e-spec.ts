/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    DeletionResult,
    LanguageCode,
    SortOrder,
    StoreGlobalCatalog,
} from '@vendure/common/lib/generated-types';
import { ROOT_COLLECTION_NAME } from '@vendure/common/lib/shared-constants';
import {
    Collection,
    CollectionModificationEvent,
    CollectionService,
    CollectionTranslation,
    DefaultJobQueuePlugin,
    EventBus,
    facetValueCollectionFilter,
    productIdCollectionFilter,
    TransactionalConnection,
    variantIdCollectionFilter,
    variantNameCollectionFilter,
} from '@vendure/core';
import {
    CreatedStore,
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import { fail } from 'assert';
import path from 'node:path';
import { Subscription } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pick } from '../../common/lib/pick';

import { collectionFragment, facetValueFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    assignCollectionsToChannelDocument,
    assignProductToChannelDocument,
    createCollectionDocument,
    createProductDocument,
    createProductVariantsDocument,
    deleteProductDocument,
    deleteProductVariantDocument,
    getAssetListDocument,
    getCollectionDocument,
    getCollectionsDocument,
    updateCollectionDocument,
    updateProductDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { sortById } from './utils/test-order-utils';

describe('Collection resolver', () => {
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        plugins: [DefaultJobQueuePlugin],
    });

    let assets: ResultOf<typeof getAssetListDocument>['assets']['items'];
    let facetValues: Array<FragmentOf<typeof facetValueFragment>>;
    let electronicsCollection: FragmentOf<typeof collectionFragment>;
    let computersCollection: FragmentOf<typeof collectionFragment>;
    let pearCollection: FragmentOf<typeof collectionFragment>;
    let electronicsBreadcrumbsCollection: FragmentOf<typeof collectionFragment>;
    let computersBreadcrumbsCollection: FragmentOf<typeof collectionFragment>;
    let pearBreadcrumbsCollection: FragmentOf<typeof collectionFragment>;
    const SECOND_CHANNEL_TOKEN = 'second_channel_token';
    let secondChannel: CreatedStore;

    // Guard for collection query results
    type CollectionResult =
        | NonNullable<ResultOf<typeof getCollectionProductVariantsDocument>['collection']>
        | NonNullable<ResultOf<typeof getCollectionDocument>['collection']>;
    const collectionResultGuard: ErrorResultGuard<CollectionResult> = createErrorResultGuard(
        input => !!input,
    );

    // Guard for product query results
    type ProductResult = NonNullable<ResultOf<typeof getProductCollectionsDocument>['product']>;
    const productResultGuard: ErrorResultGuard<ProductResult> = createErrorResultGuard(input => !!input);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-collections.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const assetsResult = await adminClient.query(getAssetListDocument, {
            options: {
                sort: {
                    name: SortOrder.ASC,
                },
            },
        });
        assets = assetsResult.assets.items;
        const facetValuesResult = await adminClient.query(getFacetValuesDocument);
        facetValues = facetValuesResult.facets.items.reduce(
            (values, facet) => [...values, ...facet.values],
            [] as Array<FragmentOf<typeof facetValueFragment>>,
        );
        secondChannel = await createStore(adminClient, {
            code: 'second-channel',
            token: SECOND_CHANNEL_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /**
     * Test case for https://github.com/vendurehq/vendure/issues/97
     */
    it('collection breadcrumbs works after bootstrap', async () => {
        const result = await adminClient.query(getCollectionBreadcrumbsDocument, {
            id: 'T_1',
        });
        expect(result.collection?.breadcrumbs[0].name).toBe(ROOT_COLLECTION_NAME);
    });

    describe('createCollection', () => {
        it('creates a root collection', async () => {
            const result = await adminClient.query(createCollectionDocument, {
                input: {
                    assetIds: [assets[0].id, assets[1].id],
                    featuredAssetId: assets[1].id,
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('electronics')}"]`,
                                },
                                {
                                    name: 'containsAny',
                                    value: 'false',
                                },
                            ],
                        },
                    ],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Electronics',
                            description: '',
                            slug: 'electronics',
                        },
                    ],
                },
            });

            electronicsCollection = result.createCollection;
            expect(electronicsCollection).toMatchSnapshot();
            expect(electronicsCollection.parent!.name).toBe(ROOT_COLLECTION_NAME);
        });

        it('creates a nested collection', async () => {
            const result = await adminClient.query(createCollectionDocument, {
                input: {
                    parentId: electronicsCollection.id,
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Computers',
                            description: '',
                            slug: 'computers',
                        },
                    ],
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('computers')}"]`,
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
            computersCollection = result.createCollection;
            expect(computersCollection.parent!.name).toBe(electronicsCollection.name);
        });

        it('creates a 2nd level nested collection', async () => {
            const result = await adminClient.query(createCollectionDocument, {
                input: {
                    parentId: computersCollection.id,
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Pear', description: '', slug: 'pear' },
                    ],
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('pear')}"]`,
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
            pearCollection = result.createCollection;
            expect(pearCollection.parent!.name).toBe(computersCollection.name);
        });

        it('slug is normalized to be url-safe', async () => {
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Accessories',
                            description: '',
                            slug: 'Accessories!',
                        },
                        {
                            languageCode: LanguageCode.de,
                            name: 'Zubehör',
                            description: '',
                            slug: 'Zubehör!',
                        },
                    ],
                    filters: [],
                },
            });

            expect(createCollection.slug).toBe('accessories');
            expect(createCollection.translations.find(t => t.languageCode === LanguageCode.en)?.slug).toBe(
                'accessories',
            );
            expect(createCollection.translations.find(t => t.languageCode === LanguageCode.de)?.slug).toBe(
                'zubehoer',
            );
        });

        it('create with duplicate slug is renamed to be unique', async () => {
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Accessories',
                            description: '',
                            slug: 'Accessories',
                        },
                        {
                            languageCode: LanguageCode.de,
                            name: 'Zubehör',
                            description: '',
                            slug: 'Zubehör',
                        },
                    ],
                    filters: [],
                },
            });

            expect(createCollection.translations.find(t => t.languageCode === LanguageCode.en)?.slug).toBe(
                'accessories-2',
            );
            expect(createCollection.translations.find(t => t.languageCode === LanguageCode.de)?.slug).toBe(
                'zubehoer-2',
            );
        });

        it('creates the duplicate slug without suffix in another channel', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Accessories',
                            description: '',
                            slug: 'Accessories',
                        },
                        {
                            languageCode: LanguageCode.de,
                            name: 'Zubehör',
                            description: '',
                            slug: 'Zubehör',
                        },
                    ],
                    filters: [],
                },
            });
            expect(createCollection.translations.find(t => t.languageCode === LanguageCode.en)?.slug).toBe(
                'accessories',
            );
            expect(createCollection.translations.find(t => t.languageCode === LanguageCode.de)?.slug).toBe(
                'zubehoer',
            );
        });

        it('creates a root collection to become a 1st level collection later #779', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const result = await adminClient.query(createCollectionDocument, {
                input: {
                    assetIds: [assets[0].id, assets[1].id],
                    featuredAssetId: assets[1].id,
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('computers')}"]`,
                                },
                                {
                                    name: 'containsAny',
                                    value: 'false',
                                },
                            ],
                        },
                    ],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Computers Breadcrumbs',
                            description: '',
                            slug: 'computers_breadcrumbs',
                        },
                    ],
                },
            });

            computersBreadcrumbsCollection = result.createCollection;
            expect(computersBreadcrumbsCollection.parent!.name).toBe(ROOT_COLLECTION_NAME);
        });
        it('creates a root collection to be a parent collection for 1st level collection with id greater than child collection #779', async () => {
            const result = await adminClient.query(createCollectionDocument, {
                input: {
                    assetIds: [assets[0].id, assets[1].id],
                    featuredAssetId: assets[1].id,
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('electronics')}"]`,
                                },
                                {
                                    name: 'containsAny',
                                    value: 'false',
                                },
                            ],
                        },
                    ],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Electronics Breadcrumbs',
                            description: '',
                            slug: 'electronics_breadcrumbs',
                        },
                    ],
                },
            });

            electronicsBreadcrumbsCollection = result.createCollection;
            expect(electronicsBreadcrumbsCollection.parent!.name).toBe(ROOT_COLLECTION_NAME);
        });
        it('creates a 2nd level nested collection #779', async () => {
            const result = await adminClient.query(createCollectionDocument, {
                input: {
                    parentId: computersBreadcrumbsCollection.id,
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Pear Breadcrumbs',
                            description: '',
                            slug: 'pear_breadcrumbs',
                        },
                    ],
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('pear')}"]`,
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
            pearBreadcrumbsCollection = result.createCollection;
            expect(pearBreadcrumbsCollection.parent!.name).toBe(computersBreadcrumbsCollection.name);
        });
    });

    describe('updateCollection', () => {
        it('updates with assets', async () => {
            const { updateCollection } = await adminClient.query(updateCollectionDocument, {
                input: {
                    id: pearCollection.id,
                    assetIds: [assets[1].id, assets[2].id],
                    featuredAssetId: assets[1].id,
                    translations: [
                        { languageCode: LanguageCode.en, description: 'Apple stuff ', slug: 'apple-stuff' },
                    ],
                },
            });

            await awaitRunningJobs(adminClient, 5000);
            expect(updateCollection).toMatchSnapshot();

            pearCollection = updateCollection;
        });

        it('updating existing assets', async () => {
            const { updateCollection } = await adminClient.query(updateCollectionDocument, {
                input: {
                    id: pearCollection.id,
                    assetIds: [assets[3].id, assets[0].id],
                    featuredAssetId: assets[3].id,
                },
            });
            await awaitRunningJobs(adminClient, 5000);
            expect(updateCollection.assets.map(a => a.id)).toEqual([assets[3].id, assets[0].id]);
        });

        it('removes all assets', async () => {
            const { updateCollection } = await adminClient.query(updateCollectionDocument, {
                input: {
                    id: pearCollection.id,
                    assetIds: [],
                },
            });
            await awaitRunningJobs(adminClient, 5000);
            expect(updateCollection.assets).toEqual([]);
            expect(updateCollection.featuredAsset).toBeNull();
        });
    });

    describe('querying', () => {
        it('collection by id', async () => {
            const result = await adminClient.query(getCollectionDocument, {
                id: computersCollection.id,
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.id).toBe(computersCollection.id);
        });

        it('collection by slug', async () => {
            const result = await adminClient.query(getCollectionDocument, {
                slug: computersCollection.slug,
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.id).toBe(computersCollection.id);
        });

        // https://github.com/vendurehq/vendure/issues/538
        it('falls back to default language slug', async () => {
            const result = await adminClient.query(
                getCollectionDocument,
                {
                    slug: computersCollection.slug,
                },
                { languageCode: LanguageCode.de },
            );
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.id).toBe(computersCollection.id);
        });

        it(
            'throws if neither id nor slug provided',
            assertThrowsWithMessage(async () => {
                await adminClient.query(getCollectionDocument, {});
            }, 'Either the Collection id or slug must be provided'),
        );

        it(
            'throws if id and slug do not refer to the same Product',
            assertThrowsWithMessage(async () => {
                await adminClient.query(getCollectionDocument, {
                    id: computersCollection.id,
                    slug: pearCollection.slug,
                });
            }, 'The provided id and slug refer to different Collections'),
        );

        it('parent field', async () => {
            const result = await adminClient.query(getCollectionDocument, {
                id: computersCollection.id,
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.parent!.name).toBe('Electronics');
        });

        // Tests fix for https://github.com/vendurehq/vendure/issues/361
        it('parent field resolved by CollectionEntityResolver', async () => {
            const { product } = await adminClient.query(getProductCollectionsWithParentDocument, {
                id: 'T_1',
            });

            expect(product?.collections.length).toBe(6);
            expect(product?.collections.sort(sortById)).toEqual([
                {
                    id: 'T_10',
                    name: 'Electronics Breadcrumbs',
                    parent: {
                        id: 'T_1',
                        name: '__root_collection__',
                    },
                },
                {
                    id: 'T_11',
                    name: 'Pear Breadcrumbs',
                    parent: {
                        id: 'T_9',
                        name: 'Computers Breadcrumbs',
                    },
                },
                {
                    id: 'T_3',
                    name: 'Electronics',
                    parent: {
                        id: 'T_1',
                        name: '__root_collection__',
                    },
                },
                {
                    id: 'T_4',
                    name: 'Computers',
                    parent: {
                        id: 'T_3',
                        name: 'Electronics',
                    },
                },
                {
                    id: 'T_5',
                    name: 'Pear',
                    parent: {
                        id: 'T_4',
                        name: 'Computers',
                    },
                },
                {
                    id: 'T_9',
                    name: 'Computers Breadcrumbs',
                    parent: {
                        id: 'T_1',
                        name: '__root_collection__',
                    },
                },
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/981
        it('nested parent field in shop API', async () => {
            const { collections } = await shopClient.query(getCollectionNestedParentsDocument);

            expect(collections.items[0].parent?.name).toBe(ROOT_COLLECTION_NAME);
        });

        it('children field', async () => {
            const result = await adminClient.query(getCollectionDocument, {
                id: electronicsCollection.id,
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.children!.length).toBe(1);
            expect(result.collection.children![0].name).toBe('Computers');
        });

        it('breadcrumbs', async () => {
            const result = await adminClient.query(getCollectionBreadcrumbsDocument, {
                id: pearCollection.id,
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.breadcrumbs).toEqual([
                { id: 'T_1', name: ROOT_COLLECTION_NAME, slug: ROOT_COLLECTION_NAME },
                {
                    id: electronicsCollection.id,
                    name: electronicsCollection.name,
                    slug: electronicsCollection.slug,
                },
                {
                    id: computersCollection.id,
                    name: computersCollection.name,
                    slug: computersCollection.slug,
                },
                { id: pearCollection.id, name: pearCollection.name, slug: pearCollection.slug },
            ]);
        });

        it('breadcrumbs for root collection', async () => {
            const result = await adminClient.query(getCollectionBreadcrumbsDocument, {
                id: 'T_1',
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.breadcrumbs).toEqual([
                { id: 'T_1', name: ROOT_COLLECTION_NAME, slug: ROOT_COLLECTION_NAME },
            ]);
        });

        it('collections.assets', async () => {
            const { collections } = await adminClient.query(
                graphql(`
                    query GetCollectionsWithAssets {
                        collections {
                            items {
                                assets {
                                    name
                                }
                            }
                        }
                    }
                `),
            );

            expect(collections.items[0].assets).toBeDefined();
        });

        // https://github.com/vendurehq/vendure/issues/642
        it('sorting on Collection.productVariants.price', async () => {
            const { collection } = await adminClient.query(getCollectionDocument, {
                id: computersCollection.id,
                variantListOptions: {
                    sort: {
                        price: SortOrder.ASC,
                    },
                },
            });
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(i => i.price)).toEqual([
                3799, 5374, 6900, 7489, 7896, 9299, 13435, 14374, 16994, 93120, 94920, 108720, 109995, 129900,
                139900, 219900, 229900,
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/3107
        it('collection list with translations, filtered by name', async () => {
            const { collections } = await adminClient.query(getCollectionListWithTranslationsDocument, {
                options: {
                    filter: {
                        name: {
                            eq: 'Electronics',
                        },
                    },
                },
            });

            expect(collections.items.length).toBeDefined();
        });
    });

    describe('moveCollection', () => {
        it('moves a collection to a new parent', async () => {
            const result = await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: pearCollection.id,
                    parentId: electronicsCollection.id,
                    index: 0,
                },
            });

            expect(result.moveCollection.parent!.id).toBe(electronicsCollection.id);

            const positions = await getChildrenOf(electronicsCollection.id);
            expect(positions.map(i => i.id)).toEqual([pearCollection.id, computersCollection.id]);
        });

        it('re-evaluates Collection contents on move', async () => {
            await awaitRunningJobs(adminClient, 5000);

            const result = await adminClient.query(getCollectionProductVariantsDocument, {
                id: pearCollection.id,
            });
            collectionResultGuard.assertSuccess(result.collection);
            expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                'Laptop 13 inch 8GB',
                'Laptop 15 inch 8GB',
                'Laptop 13 inch 16GB',
                'Laptop 15 inch 16GB',
                'Instant Camera',
            ]);
        });

        it('moves a 1st level collection to a new parent to check breadcrumbs', async () => {
            const result = await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: computersBreadcrumbsCollection.id,
                    parentId: electronicsBreadcrumbsCollection.id,
                    index: 0,
                },
            });

            expect(result.moveCollection.parent!.id).toBe(electronicsBreadcrumbsCollection.id);

            const positions = await getChildrenOf(electronicsBreadcrumbsCollection.id);
            expect(positions.map(i => i.id)).toEqual([computersBreadcrumbsCollection.id]);
        });

        it('breadcrumbs for collection with ids out of order', async () => {
            const result = await adminClient.query(getCollectionBreadcrumbsDocument, {
                id: pearBreadcrumbsCollection.id,
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.breadcrumbs).toEqual([
                { id: 'T_1', name: ROOT_COLLECTION_NAME, slug: ROOT_COLLECTION_NAME },
                {
                    id: electronicsBreadcrumbsCollection.id,
                    name: electronicsBreadcrumbsCollection.name,
                    slug: electronicsBreadcrumbsCollection.slug,
                },
                {
                    id: computersBreadcrumbsCollection.id,
                    name: computersBreadcrumbsCollection.name,
                    slug: computersBreadcrumbsCollection.slug,
                },
                {
                    id: pearBreadcrumbsCollection.id,
                    name: pearBreadcrumbsCollection.name,
                    slug: pearBreadcrumbsCollection.slug,
                },
            ]);
        });

        it('alters the position in the current parent 1', async () => {
            await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: computersCollection.id,
                    parentId: electronicsCollection.id,
                    index: 0,
                },
            });

            const afterResult = await getChildrenOf(electronicsCollection.id);
            expect(afterResult.map(i => i.id)).toEqual([computersCollection.id, pearCollection.id]);
        });

        it('alters the position in the current parent 2', async () => {
            await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: pearCollection.id,
                    parentId: electronicsCollection.id,
                    index: 0,
                },
            });

            const afterResult = await getChildrenOf(electronicsCollection.id);
            expect(afterResult.map(i => i.id)).toEqual([pearCollection.id, computersCollection.id]);
        });

        it('corrects an out-of-bounds negative index value', async () => {
            await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: pearCollection.id,
                    parentId: electronicsCollection.id,
                    index: -3,
                },
            });

            const afterResult = await getChildrenOf(electronicsCollection.id);
            expect(afterResult.map(i => i.id)).toEqual([pearCollection.id, computersCollection.id]);
        });

        it('corrects an out-of-bounds positive index value', async () => {
            await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: pearCollection.id,
                    parentId: electronicsCollection.id,
                    index: 10,
                },
            });

            const afterResult = await getChildrenOf(electronicsCollection.id);
            expect(afterResult.map(i => i.id)).toEqual([computersCollection.id, pearCollection.id]);
        });

        it(
            'throws if attempting to move into self',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(moveCollectionDocument, {
                        input: {
                            collectionId: pearCollection.id,
                            parentId: pearCollection.id,
                            index: 0,
                        },
                    }),
                'Cannot move a Collection into itself',
            ),
        );

        it(
            'throws if attempting to move into a descendant of self',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(moveCollectionDocument, {
                        input: {
                            collectionId: pearCollection.id,
                            parentId: pearCollection.id,
                            index: 0,
                        },
                    }),
                'Cannot move a Collection into itself',
            ),
        );

        // https://github.com/vendurehq/vendure/issues/1595
        it('children correctly ordered', async () => {
            await adminClient.query(moveCollectionDocument, {
                input: {
                    collectionId: computersCollection.id,
                    parentId: 'T_1',
                    index: 4,
                },
            });
            const result = await adminClient.query(getCollectionDocument, {
                id: 'T_1',
            });
            if (!result.collection) {
                fail('did not return the collection');
                return;
            }
            expect(result.collection.children?.map(c => (c as any).position)).toEqual([0, 1, 2, 3, 4, 5, 6]);
        });

        async function getChildrenOf(parentId: string): Promise<Array<{ name: string; id: string }>> {
            const result = await adminClient.query(getCollectionsDocument);
            return result.collections.items.filter(i => i.parent!.id === parentId);
        }
    });

    describe('deleteCollection', () => {
        let collectionToDeleteParent: ResultOf<typeof createCollectionDocument>['createCollection'];
        let collectionToDeleteChild: ResultOf<typeof createCollectionDocument>['createCollection'];
        let laptopProductId: string;

        beforeAll(async () => {
            const result1 = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [
                        {
                            code: variantNameCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'operator',
                                    value: 'contains',
                                },
                                {
                                    name: 'term',
                                    value: 'laptop',
                                },
                            ],
                        },
                    ],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Delete Me Parent',
                            description: '',
                            slug: 'delete-me-parent',
                        },
                    ],
                    assetIds: ['T_1'],
                },
            });
            collectionToDeleteParent = result1.createCollection;

            const result2 = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Delete Me Child',
                            description: '',
                            slug: 'delete-me-child',
                        },
                    ],
                    parentId: collectionToDeleteParent.id,
                    assetIds: ['T_2'],
                },
            });
            collectionToDeleteChild = result2.createCollection;
            await awaitRunningJobs(adminClient, 5000);
        });

        it(
            'throws for invalid collection id',
            assertThrowsWithMessage(async () => {
                await adminClient.query(deleteCollectionDocument, {
                    id: 'T_999',
                });
            }, 'No Collection with the id "999" could be found'),
        );

        it('collection and product related prior to deletion', async () => {
            const { collection } = await adminClient.query(getCollectionProductVariantsDocument, {
                id: collectionToDeleteParent.id,
            });
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(pick(['name']))).toEqual([
                { name: 'Laptop 13 inch 8GB' },
                { name: 'Laptop 15 inch 8GB' },
                { name: 'Laptop 13 inch 16GB' },
                { name: 'Laptop 15 inch 16GB' },
            ]);

            laptopProductId = collection.productVariants.items[0].productId;

            const { product } = await adminClient.query(getProductCollectionsDocument, {
                id: laptopProductId,
            });
            productResultGuard.assertSuccess(product);
            expect(product.collections).toEqual([
                {
                    id: 'T_3',
                    name: 'Electronics',
                },
                {
                    id: 'T_4',
                    name: 'Computers',
                },
                {
                    id: 'T_5',
                    name: 'Pear',
                },
                {
                    id: 'T_9',
                    name: 'Computers Breadcrumbs',
                },
                {
                    id: 'T_10',
                    name: 'Electronics Breadcrumbs',
                },
                {
                    id: 'T_11',
                    name: 'Pear Breadcrumbs',
                },
                {
                    id: 'T_12',
                    name: 'Delete Me Parent',
                },
                {
                    id: 'T_13',
                    name: 'Delete Me Child',
                },
            ]);
        });

        it('deleteCollection works', async () => {
            const { deleteCollection } = await adminClient.query(deleteCollectionDocument, {
                id: collectionToDeleteParent.id,
            });

            expect(deleteCollection.result).toBe(DeletionResult.DELETED);
        });

        it('deleted parent collection is null', async () => {
            const { collection } = await adminClient.query(getCollectionDocument, {
                id: collectionToDeleteParent.id,
            });
            expect(collection).toBeNull();
        });

        it('deleted child collection is null', async () => {
            const { collection } = await adminClient.query(getCollectionDocument, {
                id: collectionToDeleteChild.id,
            });
            expect(collection).toBeNull();
        });

        it('product no longer lists collection', async () => {
            const { product } = await adminClient.query(getProductCollectionsDocument, {
                id: laptopProductId,
            });
            productResultGuard.assertSuccess(product);
            expect(product.collections).toEqual([
                { id: 'T_3', name: 'Electronics' },
                { id: 'T_4', name: 'Computers' },
                { id: 'T_5', name: 'Pear' },
                {
                    id: 'T_9',
                    name: 'Computers Breadcrumbs',
                },
                {
                    id: 'T_10',
                    name: 'Electronics Breadcrumbs',
                },
                {
                    id: 'T_11',
                    name: 'Pear Breadcrumbs',
                },
            ]);
        });
    });

    describe('filters', () => {
        it('Collection with no filters has no productVariants', async () => {
            const result = await adminClient.query(createCollectionSelectVariantsDocument, {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Empty', description: '', slug: 'empty' },
                    ],
                    filters: [],
                },
            });
            expect(result.createCollection.productVariants.totalItems).toBe(0);
        });

        describe('facetValue filter', () => {
            it('electronics', async () => {
                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: electronicsCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Gaming PC R7-2700 240GB SSD',
                    'Gaming PC i7-8700 120GB SSD',
                    'Gaming PC R7-2700 120GB SSD',
                    'Hard Drive 1TB',
                    'Hard Drive 2TB',
                    'Hard Drive 3TB',
                    'Hard Drive 4TB',
                    'Hard Drive 6TB',
                    'Clacky Keyboard',
                    'USB Cable',
                    'Instant Camera',
                    'Camera Lens',
                    'Tripod',
                    'SLR Camera',
                ]);
            });

            it('computers', async () => {
                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: computersCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Gaming PC R7-2700 240GB SSD',
                    'Gaming PC i7-8700 120GB SSD',
                    'Gaming PC R7-2700 120GB SSD',
                    'Hard Drive 1TB',
                    'Hard Drive 2TB',
                    'Hard Drive 3TB',
                    'Hard Drive 4TB',
                    'Hard Drive 6TB',
                    'Clacky Keyboard',
                    'USB Cable',
                ]);
            });

            it('photo AND pear', async () => {
                const result = await adminClient.query(createCollectionSelectVariantsDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Photo AND Pear',
                                description: '',
                                slug: 'photo-and-pear',
                            },
                        ],
                        filters: [
                            {
                                code: facetValueCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'facetValueIds',
                                        value: `["${getFacetValueId('pear')}", "${getFacetValueId(
                                            'photo',
                                        )}"]`,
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

                await awaitRunningJobs(adminClient, 5000);
                const { collection } = await adminClient.query(getCollectionDocument, {
                    id: result.createCollection.id,
                });
                collectionResultGuard.assertSuccess(collection);
                expect(collection.productVariants.items.map(i => i.name)).toEqual(['Instant Camera']);
            });

            it('photo OR pear', async () => {
                const result = await adminClient.query(createCollectionSelectVariantsDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Photo OR Pear',
                                description: '',
                                slug: 'photo-or-pear',
                            },
                        ],
                        filters: [
                            {
                                code: facetValueCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'facetValueIds',
                                        value: `["${getFacetValueId('pear')}", "${getFacetValueId(
                                            'photo',
                                        )}"]`,
                                    },
                                    {
                                        name: 'containsAny',
                                        value: 'true',
                                    },
                                ],
                            },
                        ],
                    },
                });

                await awaitRunningJobs(adminClient, 5000);
                const { collection } = await adminClient.query(getCollectionDocument, {
                    id: result.createCollection.id,
                });
                collectionResultGuard.assertSuccess(collection);
                expect(collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Instant Camera',
                    'Camera Lens',
                    'Tripod',
                    'SLR Camera',
                    'Hat',
                ]);
            });

            it('bell OR pear in computers', async () => {
                const result = await adminClient.query(createCollectionSelectVariantsDocument, {
                    input: {
                        parentId: computersCollection.id,
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Bell OR Pear Computers',
                                description: '',
                                slug: 'bell-or-pear',
                            },
                        ],
                        filters: [
                            {
                                code: facetValueCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'facetValueIds',
                                        value: `["${getFacetValueId('pear')}", "${getFacetValueId('bell')}"]`,
                                    },
                                    {
                                        name: 'containsAny',
                                        value: 'true',
                                    },
                                ],
                            },
                        ],
                    },
                });

                await awaitRunningJobs(adminClient, 5000);
                const { collection } = await adminClient.query(getCollectionDocument, {
                    id: result.createCollection.id,
                });
                collectionResultGuard.assertSuccess(collection);
                expect(collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                ]);
            });
        });

        describe('variantName filter', () => {
            async function createVariantNameFilteredCollection(
                operator: string,
                term: string,
                parentId?: string,
            ): Promise<FragmentOf<typeof collectionFragment>> {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        parentId,
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: `${operator} ${term}`,
                                description: '',
                                slug: `${operator} ${term}`,
                            },
                        ],
                        filters: [
                            {
                                code: variantNameCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'operator',
                                        value: operator,
                                    },
                                    {
                                        name: 'term',
                                        value: term,
                                    },
                                ],
                            },
                        ],
                    },
                });
                await awaitRunningJobs(adminClient, 5000);
                return createCollection;
            }

            it('contains operator', async () => {
                const collection = await createVariantNameFilteredCollection('contains', 'camera');

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: collection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Instant Camera',
                    'Camera Lens',
                    'SLR Camera',
                ]);
            });

            it('startsWith operator', async () => {
                const collection = await createVariantNameFilteredCollection('startsWith', 'camera');

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: collection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual(['Camera Lens']);
            });

            it('endsWith operator', async () => {
                const collection = await createVariantNameFilteredCollection('endsWith', 'camera');

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: collection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Instant Camera',
                    'SLR Camera',
                ]);
            });

            it('doesNotContain operator', async () => {
                const collection = await createVariantNameFilteredCollection('doesNotContain', 'camera');

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: collection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Gaming PC R7-2700 240GB SSD',
                    'Gaming PC i7-8700 120GB SSD',
                    'Gaming PC R7-2700 120GB SSD',
                    'Hard Drive 1TB',
                    'Hard Drive 2TB',
                    'Hard Drive 3TB',
                    'Hard Drive 4TB',
                    'Hard Drive 6TB',
                    'Clacky Keyboard',
                    'USB Cable',
                    'Tripod',
                    'Hat',
                    'Boots',
                ]);
            });

            // https://github.com/vendurehq/vendure/issues/927
            it('nested variantName filter', async () => {
                const parent = await createVariantNameFilteredCollection('contains', 'lap');

                const parentResult = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: parent.id,
                });

                expect(parentResult.collection?.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                ]);

                const child = await createVariantNameFilteredCollection('contains', 'GB', parent.id);

                const childResult = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: child.id,
                });

                expect(childResult.collection?.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                ]);
            });
        });

        describe('variantId filter', () => {
            it('contains expects variants', async () => {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'variantId filter test',
                                description: '',
                                slug: 'variantId-filter-test',
                            },
                        ],
                        filters: [
                            {
                                code: variantIdCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'variantIds',
                                        value: '["T_1", "T_4"]',
                                    },
                                ],
                            },
                        ],
                    },
                });
                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: createCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.id).sort()).toEqual(['T_1', 'T_4']);
            });
        });

        describe('productId filter', () => {
            it('contains expects variants', async () => {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'productId filter test',
                                description: '',
                                slug: 'productId-filter-test',
                            },
                        ],
                        filters: [
                            {
                                code: productIdCollectionFilter.code,
                                arguments: [
                                    {
                                        name: 'productIds',
                                        value: '["T_2"]',
                                    },
                                ],
                            },
                        ],
                    },
                });
                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: createCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.id).sort()).toEqual(['T_5', 'T_6']);
            });
        });

        describe('re-evaluation of contents on changes', () => {
            const getProductsWithVariantIdsDocument = graphql(`
                query GetProductsWithVariantIds {
                    products(options: { sort: { id: ASC } }) {
                        items {
                            id
                            name
                            variants {
                                id
                                name
                            }
                        }
                    }
                }
            `);
            let products: ResultOf<typeof getProductsWithVariantIdsDocument>['products']['items'];

            beforeAll(async () => {
                const result = await adminClient.query(getProductsWithVariantIdsDocument);
                products = result.products.items;
            });

            it('updates contents when Product is updated', async () => {
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: products[1].id,
                        facetValueIds: [
                            getFacetValueId('electronics'),
                            getFacetValueId('computers'),
                            getFacetValueId('pear'),
                        ],
                    },
                });

                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: pearCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Instant Camera',
                ]);
            });

            it('updates contents when ProductVariant is updated', async () => {
                const gamingPc240GB = products
                    .find(p => p.name === 'Gaming PC')!
                    .variants.find(v => v.name.includes('240GB'))!;
                await adminClient.query(updateProductVariantsDocument, {
                    input: [
                        {
                            id: gamingPc240GB.id,
                            facetValueIds: [getFacetValueId('pear')],
                        },
                    ],
                });

                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: pearCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Instant Camera',
                ]);
            });

            it('correctly filters when ProductVariant and Product both have matching FacetValue', async () => {
                const gamingPc240GB = products
                    .find(p => p.name === 'Gaming PC')!
                    .variants.find(v => v.name.includes('240GB'))!;
                await adminClient.query(updateProductVariantsDocument, {
                    input: [
                        {
                            id: gamingPc240GB.id,
                            facetValueIds: [getFacetValueId('electronics'), getFacetValueId('pear')],
                        },
                    ],
                });

                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: pearCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Instant Camera',
                ]);
            });
        });

        describe('filter inheritance', () => {
            let clothesCollectionId: string;

            it('filter inheritance of nested collections (issue #158)', async () => {
                const { createCollection: pearElectronics } = await adminClient.query(
                    createCollectionSelectVariantsDocument,
                    {
                        input: {
                            parentId: electronicsCollection.id,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'pear electronics',
                                    description: '',
                                    slug: 'pear-electronics',
                                },
                            ],
                            filters: [
                                {
                                    code: facetValueCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'facetValueIds',
                                            value: `["${getFacetValueId('pear')}"]`,
                                        },
                                        {
                                            name: 'containsAny',
                                            value: 'false',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );

                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: pearElectronics.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual([
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 8GB',
                    'Laptop 13 inch 16GB',
                    'Laptop 15 inch 16GB',
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Instant Camera',
                    // no "Hat"
                ]);
            });

            it('child collection with no inheritance', async () => {
                const { createCollection: clothesCollection } = await adminClient.query(
                    createCollectionSelectVariantsDocument,
                    {
                        input: {
                            parentId: electronicsCollection.id,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'clothes',
                                    description: '',
                                    slug: 'clothes',
                                },
                            ],
                            inheritFilters: false,
                            filters: [
                                {
                                    code: facetValueCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'facetValueIds',
                                            value: `["${getFacetValueId('clothing')}"]`,
                                        },
                                        {
                                            name: 'containsAny',
                                            value: 'false',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );

                await awaitRunningJobs(adminClient, 5000);

                clothesCollectionId = clothesCollection.id;

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: clothesCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual(['Hat', 'Boots']);
            });

            it('grandchild collection with inheritance (root -> no inherit -> inherit', async () => {
                const { createCollection: footwearCollection } = await adminClient.query(
                    createCollectionSelectVariantsDocument,
                    {
                        input: {
                            parentId: clothesCollectionId,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'footwear',
                                    description: '',
                                    slug: 'footwear',
                                },
                            ],
                            inheritFilters: true,
                            filters: [
                                {
                                    code: facetValueCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'facetValueIds',
                                            value: `["${getFacetValueId('footwear')}"]`,
                                        },
                                        {
                                            name: 'containsAny',
                                            value: 'false',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );

                await awaitRunningJobs(adminClient, 5000);

                const result = await adminClient.query(getCollectionProductVariantsDocument, {
                    id: footwearCollection.id,
                });
                collectionResultGuard.assertSuccess(result.collection);
                expect(result.collection.productVariants.items.map(i => i.name)).toEqual(['Boots']);
            });
        });

        describe('previewCollectionVariants', () => {
            it('returns correct contents', async () => {
                const { previewCollectionVariants } = await adminClient.query(
                    previewCollectionVariantsDocument,
                    {
                        input: {
                            parentId: electronicsCollection.parent?.id,
                            inheritFilters: true,
                            filters: [
                                {
                                    code: facetValueCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'facetValueIds',
                                            value: `["${getFacetValueId('electronics')}","${getFacetValueId(
                                                'pear',
                                            )}"]`,
                                        },
                                        {
                                            name: 'containsAny',
                                            value: 'false',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );
                expect(previewCollectionVariants.items.map(i => i.name).sort()).toEqual([
                    'Curvy Monitor 24 inch',
                    'Curvy Monitor 27 inch',
                    'Gaming PC i7-8700 240GB SSD',
                    'Instant Camera',
                    'Laptop 13 inch 16GB',
                    'Laptop 13 inch 8GB',
                    'Laptop 15 inch 16GB',
                    'Laptop 15 inch 8GB',
                ]);
            });

            it('works with list options', async () => {
                const { previewCollectionVariants } = await adminClient.query(
                    previewCollectionVariantsDocument,
                    {
                        input: {
                            parentId: electronicsCollection.parent?.id,
                            inheritFilters: true,
                            filters: [
                                {
                                    code: facetValueCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'facetValueIds',
                                            value: `["${getFacetValueId('electronics')}"]`,
                                        },
                                        {
                                            name: 'containsAny',
                                            value: 'false',
                                        },
                                    ],
                                },
                            ],
                        },
                        options: {
                            sort: {
                                name: SortOrder.ASC,
                            },
                            filter: {
                                name: {
                                    contains: 'mon',
                                },
                            },
                            take: 5,
                        },
                    },
                );
                expect(previewCollectionVariants.items).toEqual([
                    { id: 'T_5', name: 'Curvy Monitor 24 inch' },
                    { id: 'T_6', name: 'Curvy Monitor 27 inch' },
                ]);
            });

            it('takes parent filters into account', async () => {
                const { previewCollectionVariants } = await adminClient.query(
                    previewCollectionVariantsDocument,
                    {
                        input: {
                            parentId: electronicsCollection.id,
                            inheritFilters: true,
                            filters: [
                                {
                                    code: variantNameCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'operator',
                                            value: 'startsWith',
                                        },
                                        {
                                            name: 'term',
                                            value: 'h',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );
                expect(previewCollectionVariants.items.map(i => i.name).sort()).toEqual([
                    'Hard Drive 1TB',
                    'Hard Drive 2TB',
                    'Hard Drive 3TB',
                    'Hard Drive 4TB',
                    'Hard Drive 6TB',
                ]);
            });

            it('ignores parent filters id inheritFilters set to false', async () => {
                const { previewCollectionVariants } = await adminClient.query(
                    previewCollectionVariantsDocument,
                    {
                        input: {
                            parentId: electronicsCollection.id,
                            inheritFilters: false,
                            filters: [
                                {
                                    code: variantNameCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'operator',
                                            value: 'startsWith',
                                        },
                                        {
                                            name: 'term',
                                            value: 'h',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );
                expect(previewCollectionVariants.items.map(i => i.name).sort()).toEqual([
                    'Hard Drive 1TB',
                    'Hard Drive 2TB',
                    'Hard Drive 3TB',
                    'Hard Drive 4TB',
                    'Hard Drive 6TB',
                    'Hat',
                ]);
            });

            it('with no parentId, operates at the root level', async () => {
                const { previewCollectionVariants } = await adminClient.query(
                    previewCollectionVariantsDocument,
                    {
                        input: {
                            inheritFilters: true,
                            filters: [
                                {
                                    code: variantNameCollectionFilter.code,
                                    arguments: [
                                        {
                                            name: 'operator',
                                            value: 'startsWith',
                                        },
                                        {
                                            name: 'term',
                                            value: 'h',
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                );
                expect(previewCollectionVariants.items.map(i => i.name).sort()).toEqual([
                    'Hard Drive 1TB',
                    'Hard Drive 2TB',
                    'Hard Drive 3TB',
                    'Hard Drive 4TB',
                    'Hard Drive 6TB',
                    'Hat',
                ]);
            });
        });
    });
    describe('Product collections property', () => {
        it('returns all collections to which the Product belongs', async () => {
            const result = await adminClient.query(getCollectionsForProductsDocument, { term: 'camera' });
            expect(result.products.items[0].collections).toEqual([
                {
                    id: 'T_3',
                    name: 'Electronics',
                },
                {
                    id: 'T_5',
                    name: 'Pear',
                },
                {
                    id: 'T_10',
                    name: 'Electronics Breadcrumbs',
                },
                {
                    id: 'T_15',
                    name: 'Photo AND Pear',
                },
                {
                    id: 'T_16',
                    name: 'Photo OR Pear',
                },
                {
                    id: 'T_18',
                    name: 'contains camera',
                },
                {
                    id: 'T_20',
                    name: 'endsWith camera',
                },
                {
                    id: 'T_26',
                    name: 'pear electronics',
                },
            ]);
        });
    });

    describe('productVariants list', () => {
        it('does not list variants from deleted products', async () => {
            await adminClient.query(deleteProductDocument, {
                id: 'T_2', // curvy monitor
            });
            await awaitRunningJobs(adminClient, 5000);
            const { collection } = await adminClient.query(getCollectionProductVariantsDocument, {
                id: pearCollection.id,
            });
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(i => i.name)).toEqual([
                'Laptop 13 inch 8GB',
                'Laptop 15 inch 8GB',
                'Laptop 13 inch 16GB',
                'Laptop 15 inch 16GB',
                'Gaming PC i7-8700 240GB SSD',
                'Instant Camera',
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/1213
        it('does not list deleted variants', async () => {
            await adminClient.query(deleteProductVariantDocument, {
                id: 'T_18', // Instant Camera
            });
            await awaitRunningJobs(adminClient, 5000);
            const { collection } = await adminClient.query(getCollectionProductVariantsDocument, {
                id: pearCollection.id,
            });
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(i => i.name)).toEqual([
                'Laptop 13 inch 8GB',
                'Laptop 15 inch 8GB',
                'Laptop 13 inch 16GB',
                'Laptop 15 inch 16GB',
                'Gaming PC i7-8700 240GB SSD',
                // 'Instant Camera',
            ]);
        });

        it('does not list disabled variants in Shop API', async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: 'T_1', enabled: false }],
            });
            await awaitRunningJobs(adminClient, 5000);

            const { collection } = await shopClient.query(getCollectionProductVariantsDocument, {
                id: pearCollection.id,
            });
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(i => i.id).includes('T_1')).toBe(false);
        });

        it('does not list variants of disabled products in Shop API', async () => {
            await adminClient.query(updateProductDocument, {
                input: { id: 'T_1', enabled: false },
            });
            await awaitRunningJobs(adminClient, 5000);

            const { collection } = await shopClient.query(getCollectionProductVariantsDocument, {
                id: pearCollection.id,
            });
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(i => i.id).includes('T_1')).toBe(false);
            expect(collection.productVariants.items.map(i => i.id).includes('T_2')).toBe(false);
            expect(collection.productVariants.items.map(i => i.id).includes('T_3')).toBe(false);
            expect(collection.productVariants.items.map(i => i.id).includes('T_4')).toBe(false);
        });

        it('handles other languages', async () => {
            await adminClient.query(updateProductDocument, {
                input: { id: 'T_1', enabled: true },
            });
            await adminClient.query(updateProductVariantsDocument, {
                input: [
                    {
                        id: 'T_2',
                        translations: [{ languageCode: LanguageCode.de, name: 'Taschenrechner 15 Zoll' }],
                    },
                ],
            });
            const { collection } = await shopClient.query(
                getCollectionProductVariantsDocument,
                {
                    id: pearCollection.id,
                },
                { languageCode: LanguageCode.de },
            );
            collectionResultGuard.assertSuccess(collection);
            expect(collection.productVariants.items.map(i => i.name)).toEqual([
                'Taschenrechner 15 Zoll',
                'Laptop 13 inch 16GB',
                'Laptop 15 inch 16GB',
                'Gaming PC i7-8700 240GB SSD',
            ]);
        });
    });

    describe('channel assignment & removal', () => {
        let testCollection: FragmentOf<typeof collectionFragment>;

        beforeAll(async () => {
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [
                        {
                            code: facetValueCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'facetValueIds',
                                    value: `["${getFacetValueId('electronics')}"]`,
                                },
                                {
                                    name: 'containsAny',
                                    value: 'false',
                                },
                            ],
                        },
                    ],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channels Test Collection',
                            description: '',
                            slug: 'channels-test-collection',
                        },
                    ],
                },
            });

            testCollection = createCollection;
        });

        it('assign to channel', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { collections: before } = await adminClient.query(getCollectionListDocument);
            expect(before.items.length).toBe(1);
            expect(before.items.map(i => i.id).includes(testCollection.id)).toBe(false);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { assignCollectionsToChannel } = await adminClient.query(
                assignCollectionsToChannelDocument,
                {
                    input: {
                        channelId: secondChannel.storeId,
                        collectionIds: [testCollection.id],
                    },
                },
            );

            expect(assignCollectionsToChannel.map(c => c.id)).toEqual([testCollection.id]);

            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { collections: after } = await adminClient.query(getCollectionListDocument);
            expect(after.items.length).toBe(2);
            expect(after.items.map(i => i.id).includes(testCollection.id)).toBe(true);
        });

        it('remove from channel', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { removeCollectionsFromChannel } = await adminClient.query(
                removeCollectionsFromChannelDocument,
                {
                    input: {
                        channelId: secondChannel.storeId,
                        collectionIds: [testCollection.id],
                    },
                },
            );

            expect(removeCollectionsFromChannel.map(c => c.id)).toEqual([testCollection.id]);

            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const { collections: after } = await adminClient.query(getCollectionListDocument);
            expect(after.items.length).toBe(1);
            expect(after.items.map(i => i.id).includes(testCollection.id)).toBe(false);
        });
    });

    describe('deleteCollections (multiple)', () => {
        let top: FragmentOf<typeof collectionFragment>;
        let child: FragmentOf<typeof collectionFragment>;
        let grandchild: FragmentOf<typeof collectionFragment>;
        beforeAll(async () => {
            async function createNewCollection(name: string, parentId?: string) {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name,
                                description: '',
                                slug: name,
                            },
                        ],
                        filters: [],
                    },
                });
                return createCollection;
            }

            top = await createNewCollection('top');
            child = await createNewCollection('child', top.id);
            grandchild = await createNewCollection('grandchild', child.id);
        });

        it('deletes all selected collections', async () => {
            const { collections: before } = await adminClient.query(getCollectionListDocument);

            expect(before.items.sort(sortById).map(pick(['name']))).toEqual([
                { name: 'top' },
                { name: 'child' },
                { name: 'grandchild' },
                { name: 'Accessories' },
            ]);

            const { deleteCollections } = await adminClient.query(deleteCollectionsBulkDocument, {
                ids: [top.id, child.id, grandchild.id],
            });

            expect(deleteCollections).toEqual([
                { result: DeletionResult.DELETED, message: null },
                { result: DeletionResult.DELETED, message: null },
                { result: DeletionResult.DELETED, message: null },
            ]);

            const { collections: after } = await adminClient.query(getCollectionListDocument);

            expect(after.items.map(pick(['id', 'name'])).sort(sortById)).toEqual([
                { id: 'T_8', name: 'Accessories' },
            ]);
        });
    });

    describe('combining an AND-ed and an OR-ed filter', () => {
        // https://github.com/vendurehq/vendure/issues/5415
        it('does not duplicate variants pulled in by the OR-ed filter when they have multiple translations', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { createProduct: nameMatchProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'combineWithAnd regression name match',
                            slug: 'combine-with-and-regression-name-match',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants: createdNameMatchVariants } = await adminClient.query(
                createProductVariantsDocument,
                {
                    input: [
                        {
                            productId: nameMatchProduct.id,
                            sku: 'COMBINE-REGRESSION-CAMERA',
                            optionIds: [],
                            translations: [
                                { languageCode: LanguageCode.en, name: 'combineWithAndRegressionCamera' },
                            ],
                        },
                    ],
                },
            );
            const nameMatchVariants = createdNameMatchVariants as Array<
                NonNullable<(typeof createdNameMatchVariants)[number]>
            >;

            // Two products, since a Product cannot have two variants with no options.
            const { createProduct: orMatchProductA } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'combineWithAnd regression id match A',
                            slug: 'combine-with-and-regression-id-match-a',
                            description: '',
                        },
                    ],
                },
            });
            const { createProduct: orMatchProductB } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'combineWithAnd regression id match B',
                            slug: 'combine-with-and-regression-id-match-b',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants: createdOrMatchVariants } = await adminClient.query(
                createProductVariantsDocument,
                {
                    input: [
                        {
                            productId: orMatchProductA.id,
                            sku: 'COMBINE-REGRESSION-OR-A',
                            optionIds: [],
                            translations: [
                                { languageCode: LanguageCode.en, name: 'combineWithAndRegressionOrA' },
                            ],
                        },
                        {
                            productId: orMatchProductB.id,
                            sku: 'COMBINE-REGRESSION-OR-B',
                            optionIds: [],
                            translations: [
                                { languageCode: LanguageCode.en, name: 'combineWithAndRegressionOrB' },
                            ],
                        },
                    ],
                },
            );
            const orMatchVariants = createdOrMatchVariants as Array<
                NonNullable<(typeof createdOrMatchVariants)[number]>
            >;

            // These only match via the OR-ed productId filter; multiple translations triggered the bug.
            await adminClient.query(updateProductVariantsDocument, {
                input: orMatchVariants.map(v => ({
                    id: v.id,
                    translations: [
                        { languageCode: LanguageCode.en, name: v.name },
                        { languageCode: LanguageCode.de, name: `${v.name} (DE)` },
                        { languageCode: LanguageCode.fr, name: `${v.name} (FR)` },
                    ],
                })),
            });

            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'combineWithAnd regression collection',
                            description: '',
                            slug: 'combine-with-and-regression-collection',
                        },
                    ],
                    filters: [
                        {
                            code: variantNameCollectionFilter.code,
                            arguments: [
                                { name: 'operator', value: 'contains' },
                                { name: 'term', value: 'combinewithandregressioncamera' },
                                { name: 'combineWithAnd', value: 'true' },
                            ],
                        },
                        {
                            code: productIdCollectionFilter.code,
                            arguments: [
                                {
                                    name: 'productIds',
                                    value: `["${orMatchProductA.id}", "${orMatchProductB.id}"]`,
                                },
                                { name: 'combineWithAnd', value: 'false' },
                            ],
                        },
                    ],
                },
            });
            // The product and variant mutations above each queue an apply-collection-filters job
            // for all Collections, and the queue runs them one at a time. On a slow runner the
            // jobs need more than 5 seconds.
            await awaitRunningJobs(adminClient, 20_000);

            const result = await adminClient.query(getCollectionProductVariantsDocument, {
                id: createCollection.id,
            });
            collectionResultGuard.assertSuccess(result.collection);

            const expectedNames = [
                ...nameMatchVariants.map(v => v.name),
                ...orMatchVariants.map(v => v.name),
            ].sort();
            // De-duplicated union of both filter branches, each variant appearing exactly once.
            expect(result.collection.productVariants.items.map(i => i.name).sort()).toEqual(expectedNames);
        });
    });

    describe('cross-channel update protection', () => {
        const CHANNEL_A_TOKEN = 'coll-cross-channel-a';
        const CHANNEL_B_TOKEN = 'coll-cross-channel-b';
        let targetCollectionId: string;

        beforeAll(async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            for (const [code, token] of [
                ['coll-cross-a', CHANNEL_A_TOKEN],
                ['coll-cross-b', CHANNEL_B_TOKEN],
            ]) {
                await createStore(adminClient, {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
            }
            adminClient.setChannelToken(CHANNEL_A_TOKEN);
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: [],
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Channel-A Collection',
                            description: 'Belongs to Channel A only',
                            slug: 'channel-a-collection',
                        },
                    ],
                },
            });
            targetCollectionId = createCollection.id;
        });

        afterAll(() => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('cannot update a Collection belonging to another channel', async () => {
            adminClient.setChannelToken(CHANNEL_B_TOKEN);
            await expect(
                adminClient.query(updateCollectionDocument, {
                    input: {
                        id: targetCollectionId,
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'PWNED-BY-CHANNEL-B',
                                description: 'TAMPERED',
                                slug: 'pwned',
                            },
                        ],
                    },
                }),
            ).rejects.toThrow(/No Collection with the id .* could be found/);

            adminClient.setChannelToken(CHANNEL_A_TOKEN);
            const { collection } = await adminClient.query(getCollectionDocument, {
                id: targetCollectionId,
            });
            expect(collection?.name).toBe('Channel-A Collection');
        });
    });

    describe('list query does not scale with Channel count', () => {
        const scalingCollectionIds: string[] = [];

        /**
         * Runs the list query and reports how many rows the database returned for it. The
         * statements are captured and re-run because the row count is what grows when an
         * unwanted relation is joined, and it is not visible in the GraphQL response.
         *
         * Only the statements carrying an `lqb__channel` alias are counted (`lqb__channelAssignment`
         * for a Collection). That alias is added by the Channel scoping join, so it selects the list query's own statements
         * and leaves out session lookups and any job queue activity, whose number varies
         * between runs. The test asserts a non-zero row count, so this narrowing fails
         * loudly rather than silently measuring nothing if that alias is ever renamed.
         */
        async function countRowsForList(): Promise<{ items: number; rows: number }> {
            const dataSource = server.app.get(TransactionalConnection).rawConnection;
            const previousLogger = dataSource.logger;
            const statements: Array<[string, any[]]> = [];
            // Derive from the existing logger rather than spreading it. TypeORM's loggers keep
            // `logQueryError` on the prototype, and a spread copies own properties only, so a
            // failing query would call an undefined method and mask itself.
            const capturingLogger = Object.create(previousLogger);
            capturingLogger.logQuery = (query: string, parameters?: any[]) =>
                statements.push([query, parameters ?? []]);
            dataSource.logger = capturingLogger;
            let items: number;
            try {
                const { collections } = await adminClient.query(collectionListForScalingDocument, {
                    options: { take: 10, filter: { name: { contains: 'Scaling' } } },
                });
                items = collections.items.length;
            } finally {
                dataSource.logger = previousLogger;
            }

            let rows = 0;
            for (const [sql, parameters] of statements) {
                if (!/^SELECT/i.test(sql.trim()) || !sql.includes('lqb__channel')) {
                    continue;
                }
                const result = await dataSource.query(sql, parameters);
                if (Array.isArray(result)) {
                    rows += result.length;
                }
            }
            return { items, rows };
        }

        beforeAll(async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            for (let p = 0; p < 3; p++) {
                const { createCollection: parent } = await adminClient.query(createCollectionDocument, {
                    input: {
                        filters: [],
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: `Scaling parent ${p}`,
                                slug: `scaling-parent-${p}`,
                                description: 'Long enough to be worth not repeating once per Channel.',
                            },
                        ],
                    },
                });
                scalingCollectionIds.push(parent.id);
                for (let c = 0; c < 2; c++) {
                    const { createCollection: child } = await adminClient.query(createCollectionDocument, {
                        input: {
                            parentId: parent.id,
                            filters: [],
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: `Scaling child ${p}-${c}`,
                                    slug: `scaling-child-${p}-${c}`,
                                    description: 'Long enough to be worth not repeating once per Channel.',
                                },
                            ],
                        },
                    });
                    scalingCollectionIds.push(child.id);
                }
            }
        });

        // A list query is scoped to a Channel by a dedicated join, so the Channels a Collection
        // is assigned to decide which Collections a page contains, and nothing else. Joining the
        // `channels` relation on top of that scoping join breaks this: Collection is a tree
        // entity, so the relation becomes a `leftJoinAndSelect` and each row of the page is
        // repeated once per Channel the Collection is assigned to.
        it('returns the same rows when the Collections are assigned to a second Channel', async () => {
            const inOneChannel = await countRowsForList();
            expect(inOneChannel.items).toBe(scalingCollectionIds.length);
            expect(inOneChannel.rows).toBeGreaterThan(0);

            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { collectionIds: scalingCollectionIds, channelId: secondChannel.storeId },
            });
            await awaitRunningJobs(adminClient);

            // The counts are deterministic, so compare exactly.
            const inTwoChannels = await countRowsForList();
            expect(inTwoChannels.items).toBe(inOneChannel.items);
            expect(inTwoChannels.rows).toBe(inOneChannel.rows);
        });
    });

    // https://github.com/vendurehq/vendure/issues/5415
    it('AND-ed variantName filters can match different translations of a variant', async () => {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const hardDriveVariantIds = ['T_11', 'T_12', 'T_13', 'T_14', 'T_15'];
        await adminClient.query(updateProductVariantsDocument, {
            input: hardDriveVariantIds.map(id => ({
                id,
                translations: [{ languageCode: LanguageCode.de, name: `Festplatte ${id}` }],
            })),
        });

        const { createCollection } = await adminClient.query(createCollectionDocument, {
            input: {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'drive and festplatte',
                        description: '',
                        slug: 'drive-and-festplatte',
                    },
                ],
                filters: [
                    {
                        code: variantNameCollectionFilter.code,
                        arguments: [
                            { name: 'operator', value: 'contains' },
                            { name: 'term', value: 'drive' },
                        ],
                    },
                    {
                        code: variantNameCollectionFilter.code,
                        arguments: [
                            { name: 'operator', value: 'contains' },
                            { name: 'term', value: 'festplatte' },
                        ],
                    },
                ],
            },
        });
        await awaitRunningJobs(adminClient, 5000);

        const result = await adminClient.query(getCollectionProductVariantsDocument, {
            id: createCollection.id,
        });
        collectionResultGuard.assertSuccess(result.collection);
        expect(result.collection.productVariants.items.map(i => i.id).sort()).toEqual(hardDriveVariantIds);
    });

    describe('productVariantCount of nested children in collection list', () => {
        let parentId: string;
        let childId: string;
        // Expected counts come from `productVariants.totalItems`, which is resolved independently
        // of `productVariantCount`. Earlier tests delete some of the fixture variants. The Shop API
        // counts only the variants it shows, so each API has its own counts.
        let expectedParentCount: number;
        let expectedChildCount: number;
        const shopExpected = { parent: 0, child: 0 };

        beforeAll(async () => {
            const createFilteredCollection = async (slug: string, facetCode: string, parent?: string) => {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        parentId: parent,
                        translations: [{ languageCode: LanguageCode.en, name: slug, description: '', slug }],
                        filters: [
                            {
                                code: facetValueCollectionFilter.code,
                                arguments: [
                                    { name: 'facetValueIds', value: `["${getFacetValueId(facetCode)}"]` },
                                    { name: 'containsAny', value: 'false' },
                                ],
                            },
                        ],
                    },
                });
                return createCollection.id;
            };
            parentId = await createFilteredCollection('variant-count-parent', 'electronics');
            childId = await createFilteredCollection('variant-count-child', 'computers', parentId);
            await awaitRunningJobs(adminClient, 5000);

            const { collection: parent } = await adminClient.query(getCollectionVariantCountDocument, {
                id: parentId,
            });
            const { collection: child } = await adminClient.query(getCollectionVariantCountDocument, {
                id: childId,
            });
            expectedParentCount = parent!.productVariants.totalItems;
            expectedChildCount = child!.productVariants.totalItems;
            for (const key of ['parent', 'child'] as const) {
                const { collection } = await shopClient.query(getCollectionVariantCountDocument, {
                    id: key === 'parent' ? parentId : childId,
                });
                shopExpected[key] = collection?.productVariants.totalItems ?? 0;
            }
        });

        // v4 channels review #16: the Shop API count leaves out the variants the Shop API does not show
        it('the Shop API counts only the variants which it shows', async () => {
            for (const id of [parentId, childId]) {
                const { collection } = await shopClient.query(getCollectionVariantCountDocument, { id });
                expect(collection?.productVariantCount).toBe(collection?.productVariants.totalItems);
            }
            expect(shopExpected.child).toBeGreaterThan(0);
        });

        it('counts are correct when queried directly', async () => {
            const { collection: parent } = await adminClient.query(getCollectionVariantCountDocument, {
                id: parentId,
            });
            const { collection: child } = await adminClient.query(getCollectionVariantCountDocument, {
                id: childId,
            });
            expect(expectedChildCount).toBeGreaterThan(0);
            expect(expectedParentCount).toBeGreaterThan(expectedChildCount);
            expect(parent?.productVariantCount).toBe(expectedParentCount);
            expect(child?.productVariantCount).toBe(expectedChildCount);
        });

        for (const apiName of ['admin', 'shop'] as const) {
            const client = () => (apiName === 'admin' ? adminClient : shopClient);
            const counts = () =>
                apiName === 'admin'
                    ? { parent: expectedParentCount, child: expectedChildCount }
                    : shopExpected;

            it(`${apiName} API: children not included in items (topLevelOnly)`, async () => {
                const { collections } = await client().query(getCollectionListVariantCountsDocument, {
                    options: { topLevelOnly: true, filter: { id: { eq: parentId } } },
                });
                expect(collections.items.map(i => i.id)).toEqual([parentId]);
                expect(collections.items[0].children).toEqual([
                    { id: childId, productVariantCount: counts().child },
                ]);
            });

            it(`${apiName} API: children also included in items`, async () => {
                const { collections } = await client().query(getCollectionListVariantCountsDocument, {
                    options: { filter: { id: { in: [parentId, childId] } } },
                });
                const parent = collections.items.find(i => i.id === parentId);
                expect(parent?.children).toEqual([{ id: childId, productVariantCount: counts().child }]);
                expect(collections.items.find(i => i.id === childId)?.productVariantCount).toBe(
                    counts().child,
                );
            });

            it(`${apiName} API: productVariantCount only requested on children`, async () => {
                const { collections } = await client().query(getCollectionListChildVariantCountsDocument, {
                    options: { topLevelOnly: true, filter: { id: { eq: parentId } } },
                });
                expect(collections.items[0].children).toEqual([
                    { id: childId, productVariantCount: counts().child },
                ]);
            });

            it(`${apiName} API: parent not included in cached counts`, async () => {
                const { collections } = await client().query(getCollectionListParentVariantCountsDocument, {
                    options: { filter: { id: { eq: childId } } },
                });
                expect(collections.items).toEqual([
                    {
                        id: childId,
                        productVariantCount: counts().child,
                        parent: { id: parentId, productVariantCount: counts().parent },
                    },
                ]);
            });
        }
    });

    // https://github.com/vendurehq/vendure/issues/5584
    describe('single root Collection across Channels', () => {
        afterAll(() => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('does not create a second root when a non-default Channel resolves the root first', async () => {
            const collectionRepo = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Collection);
            const rootsBefore = await collectionRepo.find({ where: { isRoot: true } });
            expect(rootsBefore.length).toBe(1);

            // Simulate a process restart: the root Collection is cached in memory per process.
            // Bracket access because the field is private; dot access fails type-checking.
            // eslint-disable-next-line @typescript-eslint/dot-notation
            server.app.get(CollectionService)['rootCollection'] = undefined;

            const createParentless = async (name: string) => {
                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [{ languageCode: LanguageCode.en, name, description: '', slug: name }],
                        filters: [],
                    },
                });
                return createCollection;
            };

            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);
            const secondChannelCollection = await createParentless('root-5584-second-channel');
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const defaultChannelCollection = await createParentless('root-5584-default-channel');

            const rootsAfter = await collectionRepo.find({ where: { isRoot: true } });
            expect(rootsAfter.map(r => r.id)).toEqual(rootsBefore.map(r => r.id));

            const toInternalId = (id: string) => parseInt(id.replace('T_', ''), 10);
            const created = await collectionRepo.find({
                where: [
                    { id: toInternalId(secondChannelCollection.id) },
                    { id: toInternalId(defaultChannelCollection.id) },
                ],
            });
            expect(created.length).toBe(2);
            expect(created.map(c => c.parentId)).toEqual([rootsBefore[0].id, rootsBefore[0].id]);

            const { collection } = await adminClient.query(getCollectionBreadcrumbsDocument, {
                id: defaultChannelCollection.id,
            });
            expect(collection?.breadcrumbs[0]).toEqual({
                id: 'T_1',
                name: ROOT_COLLECTION_NAME,
                slug: ROOT_COLLECTION_NAME,
            });
        });

        it('resolves the original root when a stray root is also assigned to the default Channel', async () => {
            const rawConnection = server.app.get(TransactionalConnection).rawConnection;
            const collectionRepo = rawConnection.getRepository(Collection);
            const [realRoot] = await collectionRepo.find({ where: { isRoot: true } });
            const defaultChannelId = 1;
            const secondChannelId = Number(secondChannel.storeId.replace('T_', ''));

            // A stray root left behind by the bug, later also assigned to the default Channel
            const strayTranslation = await rawConnection.getRepository(CollectionTranslation).save(
                new CollectionTranslation({
                    languageCode: LanguageCode.en,
                    name: ROOT_COLLECTION_NAME,
                    description: '',
                    slug: ROOT_COLLECTION_NAME,
                }),
            );
            const strayRoot = await collectionRepo.save(
                new Collection({
                    isRoot: true,
                    position: 0,
                    filters: [],
                    translations: [strayTranslation],
                    channels: [{ id: secondChannelId }, { id: defaultChannelId }] as any,
                }),
            );
            try {
                // Without an ORDER BY, postgres returns the root lookup's rows in physical order, and
                // re-writing the real root's rows places them after the stray root's. sqlite, mysql and
                // mariadb return them in id order, so there this test passes with or without the fix.
                const channelsRelation = collectionRepo
                    .createQueryBuilder()
                    .relation(Collection, 'channels')
                    .of(realRoot.id);
                await channelsRelation.remove(defaultChannelId);
                await channelsRelation.add(defaultChannelId);
                await collectionRepo.update({ id: realRoot.id }, { position: 0 });
                // eslint-disable-next-line @typescript-eslint/dot-notation
                server.app.get(CollectionService)['rootCollection'] = undefined;

                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        filters: [],
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'root-5584-stray-root-on-default',
                                description: '',
                                slug: 'root-5584-stray-root-on-default',
                            },
                        ],
                    },
                });
                expect(createCollection.parent?.id).toBe('T_1');
                const { collection } = await adminClient.query(getCollectionBreadcrumbsDocument, {
                    id: createCollection.id,
                });
                expect(collection?.breadcrumbs[0].id).toBe('T_1');
            } finally {
                await collectionRepo.update({ parentId: strayRoot.id }, { parentId: realRoot.id });
                await collectionRepo.delete({ id: strayRoot.id });
                // eslint-disable-next-line @typescript-eslint/dot-notation
                server.app.get(CollectionService)['rootCollection'] = undefined;
            }
        });
    });

    // A global Collection's filters run once, in a global context, however many Stores list it.
    // Each Store's reads keep only the variants that Store sells.
    describe('filters of a global Collection with a SELECTED and an ALL Store', () => {
        const STORE_A_TOKEN = 'filters-selected-store';
        const STORE_B_TOKEN = 'filters-all-store';
        let storeAId: string;
        let globalCollectionId: string;
        let storeAVariantIds: string[];
        let globalVariantIds: string[];
        let seenJobIds: Set<string>;
        let subscription: Subscription | undefined;
        // The context of each CollectionModificationEvent, by Collection id
        const eventContexts = new Map<string, { isGlobal: boolean; storeId?: string }>();

        const numericId = (id: string) => id.replace('T_', '');
        const productIdFilter = (productIds: string[]) => [
            {
                code: productIdCollectionFilter.code,
                arguments: [{ name: 'productIds', value: JSON.stringify(productIds) }],
            },
        ];

        async function createStoreWithCatalog(token: string, globalCatalog: StoreGlobalCatalog) {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { storeId } = await createStore(adminClient, {
                code: token,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            await adminClient.query(setGlobalCatalogDocument, {
                id: storeId,
                globalCatalog,
            });
            return storeId;
        }

        /** The apply-collection-filters jobs which settled since the last call. */
        async function newFilterJobs() {
            await awaitRunningJobs(adminClient, 10_000);
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { jobs } = await adminClient.query(getFilterJobsDocument);
            // Sorted newest first, so that this test's jobs are on the first page, then put back
            // in the order they were created
            const fresh = jobs.items.filter(job => !seenJobIds.has(job.id)).reverse();
            fresh.forEach(job => seenJobIds.add(job.id));
            return fresh.map(job => ({
                state: job.state,
                ctx: job.data.ctx,
                collectionIds: job.data.collectionIds.map(String),
                processedCollections: job.result?.processedCollections,
            }));
        }

        async function variantIdsIn(token: string, collectionId: string) {
            adminClient.setChannelToken(token);
            const { collection } = await adminClient.query(getCollectionProductVariantsDocument, {
                id: collectionId,
            });
            return collection?.productVariants.items.map(v => v.id).sort();
        }

        beforeAll(async () => {
            storeAId = await createStoreWithCatalog(STORE_A_TOKEN, StoreGlobalCatalog.SELECTED);
            await createStoreWithCatalog(STORE_B_TOKEN, StoreGlobalCatalog.ALL);
            // Store A sells Product T_3 and its variants. Store B sells every global Product.
            const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
                input: { channelId: storeAId, productIds: ['T_3'] },
            });
            storeAVariantIds = assignProductsToChannel[0].variants.map(v => v.id).sort();
            const { product: laptop } = await adminClient.query(productVariantIdsDocument, { id: 'T_1' });
            globalVariantIds = [...(laptop?.variants.map(v => v.id) ?? []), ...storeAVariantIds].sort();
            expect(storeAVariantIds.length).toBeGreaterThan(0);
            subscription = server.app
                .get(EventBus)
                .ofType(CollectionModificationEvent)
                .subscribe(event =>
                    eventContexts.set(String(event.collection.id), {
                        isGlobal: event.ctx.isGlobal,
                        storeId: event.ctx.store?.id == null ? undefined : String(event.ctx.store.id),
                    }),
                );
            seenJobIds = new Set();
            await newFilterJobs();
        });

        afterAll(() => {
            subscription?.unsubscribe();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('runs the filters of a new global Collection once, in a global context', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: productIdFilter(['T_1', 'T_3']),
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Shared by ALL Stores',
                            description: '',
                            slug: 'shared-by-all-stores',
                        },
                    ],
                },
            });
            globalCollectionId = createCollection.id;

            expect(await newFilterJobs()).toEqual([
                {
                    state: 'COMPLETED',
                    ctx: { languageCode: LanguageCode.en },
                    collectionIds: [numericId(globalCollectionId)],
                    processedCollections: 1,
                },
            ]);
            // With several Stores, a global context has no Store
            expect(eventContexts.get(numericId(globalCollectionId))).toEqual({
                isGlobal: true,
                storeId: undefined,
            });
        });

        it('shows in each Store only the variants that Store sells', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: storeAId, collectionIds: [globalCollectionId] },
            });

            const everyVariant = await variantIdsIn(E2E_DEFAULT_CHANNEL_TOKEN, globalCollectionId);
            expect(everyVariant).toEqual(globalVariantIds);
            expect(await variantIdsIn(STORE_A_TOKEN, globalCollectionId)).toEqual(storeAVariantIds);
            // Store B is ALL, so it lists the Collection and sells every one of its variants
            expect(await variantIdsIn(STORE_B_TOKEN, globalCollectionId)).toEqual(globalVariantIds);
        });

        it('does not run the filters again when the Collection is assigned to another Store', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: secondChannel.storeId, collectionIds: [globalCollectionId] },
            });

            expect(await newFilterJobs()).toEqual([]);
        });

        it("runs a Store's own Collection in that Store's context", async () => {
            adminClient.setChannelToken(STORE_A_TOKEN);
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    filters: productIdFilter(['T_3']),
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Store A only',
                            description: '',
                            slug: 'store-a-only',
                        },
                    ],
                },
            });

            expect(await newFilterJobs()).toEqual([
                {
                    state: 'COMPLETED',
                    ctx: { languageCode: LanguageCode.en },
                    collectionIds: [numericId(createCollection.id)],
                    processedCollections: 1,
                },
            ]);
            expect(eventContexts.get(numericId(createCollection.id))).toEqual({
                isGlobal: false,
                storeId: numericId(storeAId),
            });
            expect(await variantIdsIn(STORE_A_TOKEN, createCollection.id)).toEqual(storeAVariantIds);
        });

        it('a product change in a Store runs one job for every Collection', async () => {
            adminClient.setChannelToken(STORE_A_TOKEN);
            await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Store A product',
                            slug: 'store-a-product',
                            description: '',
                        },
                    ],
                },
            });

            const collectionCount = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Collection)
                .count();
            expect(await newFilterJobs()).toEqual([
                {
                    state: 'COMPLETED',
                    ctx: { languageCode: LanguageCode.en },
                    collectionIds: [],
                    processedCollections: collectionCount,
                },
            ]);
        });
    });

    function getFacetValueId(code: string): string {
        const match = facetValues.find(fv => fv.code === code);
        if (!match) {
            throw new Error(`Could not find a FacetValue with the code "${code}"`);
        }
        return match.id;
    }
});

export const getCollectionListDocument = graphql(
    `
        query GetCollectionListAdmin($options: CollectionListOptions) {
            collections(options: $options) {
                items {
                    ...Collection
                }
                totalItems
            }
        }
    `,
    [collectionFragment],
);

export const getCollectionListWithTranslationsDocument = graphql(`
    query GetCollectionListWithTranslations($options: CollectionListOptions) {
        collections(options: $options) {
            items {
                id
                name
                translations {
                    id
                    name
                }
            }
        }
    }
`);

export const moveCollectionDocument = graphql(
    `
        mutation MoveCollection($input: MoveCollectionInput!) {
            moveCollection(input: $input) {
                ...Collection
            }
        }
    `,
    [collectionFragment],
);

const getFacetValuesDocument = graphql(
    `
        query GetFacetWithFacetValues {
            facets {
                items {
                    values {
                        ...FacetValue
                    }
                }
            }
        }
    `,
    [facetValueFragment],
);

const getCollectionProductVariantsDocument = graphql(`
    query GetCollectionProducts($id: ID!) {
        collection(id: $id) {
            productVariants(options: { sort: { id: ASC } }) {
                items {
                    id
                    name
                    facetValues {
                        code
                    }
                    productId
                }
            }
        }
    }
`);

const createCollectionSelectVariantsDocument = graphql(`
    mutation CreateCollectionSelectVariants($input: CreateCollectionInput!) {
        createCollection(input: $input) {
            id
            productVariants {
                items {
                    name
                }
                totalItems
            }
        }
    }
`);

const getCollectionBreadcrumbsDocument = graphql(`
    query GetCollectionBreadcrumbs($id: ID!) {
        collection(id: $id) {
            breadcrumbs {
                id
                name
                slug
            }
        }
    }
`);

const getCollectionsForProductsDocument = graphql(`
    query GetCollectionsForProducts($term: String!) {
        products(options: { filter: { name: { contains: $term } } }) {
            items {
                id
                name
                collections {
                    id
                    name
                }
            }
        }
    }
`);

const deleteCollectionDocument = graphql(`
    mutation DeleteCollection($id: ID!) {
        deleteCollection(id: $id) {
            result
            message
        }
    }
`);

const getProductCollectionsDocument = graphql(`
    query GetProductCollections($id: ID!) {
        product(id: $id) {
            id
            collections {
                id
                name
            }
        }
    }
`);

const getProductCollectionsWithParentDocument = graphql(`
    query GetProductCollectionsWithParent($id: ID!) {
        product(id: $id) {
            id
            collections {
                id
                name
                parent {
                    id
                    name
                }
            }
        }
    }
`);

const getCollectionNestedParentsDocument = graphql(`
    query GetCollectionNestedParents {
        collections {
            items {
                id
                name
                parent {
                    name
                    parent {
                        name
                        parent {
                            name
                        }
                    }
                }
            }
        }
    }
`);

const getCollectionVariantCountDocument = graphql(`
    query GetCollectionVariantCount($id: ID!) {
        collection(id: $id) {
            id
            productVariantCount
            productVariants {
                totalItems
            }
        }
    }
`);

const getCollectionListVariantCountsDocument = graphql(`
    query GetCollectionListVariantCounts($options: CollectionListOptions) {
        collections(options: $options) {
            items {
                id
                productVariantCount
                children {
                    id
                    productVariantCount
                }
            }
        }
    }
`);

const getCollectionListChildVariantCountsDocument = graphql(`
    query GetCollectionListChildVariantCounts($options: CollectionListOptions) {
        collections(options: $options) {
            items {
                id
                children {
                    id
                    productVariantCount
                }
            }
        }
    }
`);

const getCollectionListParentVariantCountsDocument = graphql(`
    query GetCollectionListParentVariantCounts($options: CollectionListOptions) {
        collections(options: $options) {
            items {
                id
                productVariantCount
                parent {
                    id
                    productVariantCount
                }
            }
        }
    }
`);

const previewCollectionVariantsDocument = graphql(`
    query PreviewCollectionVariants(
        $input: PreviewCollectionVariantsInput!
        $options: ProductVariantListOptions
    ) {
        previewCollectionVariants(input: $input, options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);

const removeCollectionsFromChannelDocument = graphql(
    `
        mutation RemoveCollectionsFromChannel($input: RemoveCollectionsFromChannelInput!) {
            removeCollectionsFromChannel(input: $input) {
                ...Collection
            }
        }
    `,
    [collectionFragment],
);

const deleteCollectionsBulkDocument = graphql(`
    mutation DeleteCollectionsBulk($ids: [ID!]!) {
        deleteCollections(ids: $ids) {
            message
            result
        }
    }
`);

/** Mirrors the Dashboard collection list, which selects `children` but no `channels`. */
const collectionListForScalingDocument = graphql(`
    query CollectionListForScaling($options: CollectionListOptions) {
        collections(options: $options) {
            totalItems
            items {
                id
                name
                description
                featuredAsset {
                    id
                }
                children {
                    id
                    name
                }
            }
        }
    }
`);

const setGlobalCatalogDocument = graphql(`
    mutation CollectionFiltersSetGlobalCatalog($id: ID!, $globalCatalog: StoreGlobalCatalog!) {
        updateChannel(input: { id: $id, globalCatalog: $globalCatalog }) {
            ... on Channel {
                id
            }
        }
    }
`);

const getFilterJobsDocument = graphql(`
    query CollectionFilterJobs {
        jobs(
            options: {
                filter: { queueName: { eq: "apply-collection-filters" } }
                sort: { createdAt: DESC }
                take: 100
            }
        ) {
            items {
                id
                state
                data
                result
            }
        }
    }
`);

const productVariantIdsDocument = graphql(`
    query CollectionFiltersProductVariantIds($id: ID!) {
        product(id: $id) {
            variants {
                id
            }
        }
    }
`);
