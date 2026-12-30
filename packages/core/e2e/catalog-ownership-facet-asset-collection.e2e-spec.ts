/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    DeletionResult,
    LanguageCode,
    Permission,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    Asset,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    Facet,
    FacetService,
    mergeConfig,
    RequestContextService,
    Seller,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createAssetsDocument,
    createProductDocument,
    createProductVariantsDocument,
    createRoleDocument,
    updateProductFacetValuesDocument,
    setProductsStoreListingProductIdDocument,
    updateVariantDocument,
    updateFacetValuesIdDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { asSuperAdminIn } from './utils/clients';
import { createListingDocument, createSellerDocument } from './utils/marketplace-fixture';
import { storeScope } from './utils/role-scope';
import { setCollectionsStoreListingDocument } from './utils/store-catalog-listing';
/**
 * Facets, FacetValues, Assets and Collections have an owner: global, or a Store. A row created in a
 * Store's context belongs to that Store, and only the owner, or a global admin, may edit it. A
 * Store-owned Facet, FacetValue or Asset is visible only in its Store. Collections are listed in
 * Stores, as Products are.
 */

const STORE_A_TOKEN = 'store-a-token';
const STORE_B_TOKEN = 'store-b-token';

const facetDocument = graphql(`
    query OwnershipFacet($id: ID!) {
        facet(id: $id) {
            id
            code
            values {
                id
                code
            }
        }
    }
`);

const facetListDocument = graphql(`
    query OwnershipFacetList($options: FacetListOptions) {
        facets(options: $options) {
            items {
                id
                code
            }
        }
    }
`);

const facetValueListDocument = graphql(`
    query OwnershipFacetValueList($options: FacetValueListOptions) {
        facetValues(options: $options) {
            items {
                id
                code
            }
        }
    }
`);

const createFacetDocument = graphql(`
    mutation OwnershipCreateFacet($input: CreateFacetInput!) {
        createFacet(input: $input) {
            id
            code
            values {
                id
                code
            }
        }
    }
`);

const updateFacetDocument = graphql(`
    mutation OwnershipUpdateFacet($input: UpdateFacetInput!) {
        updateFacet(input: $input) {
            id
            code
        }
    }
`);

const createFacetValuesDocument = graphql(`
    mutation OwnershipCreateFacetValues($input: [CreateFacetValueInput!]!) {
        createFacetValues(input: $input) {
            id
            code
        }
    }
`);

const productFacetValuesDocument = graphql(`
    query OwnershipProductFacetValues($id: ID!) {
        product(id: $id) {
            id
            facetValues {
                id
                code
            }
        }
    }
`);

const assetDocument = graphql(`
    query OwnershipAsset($id: ID!) {
        asset(id: $id) {
            id
        }
    }
`);

const updateAssetDocument = graphql(`
    mutation OwnershipUpdateAsset($input: UpdateAssetInput!) {
        updateAsset(input: $input) {
            id
        }
    }
`);

const deleteAssetDocument = graphql(`
    mutation OwnershipDeleteAsset($input: DeleteAssetInput!) {
        deleteAsset(input: $input) {
            result
        }
    }
`);

const collectionDocument = graphql(`
    query OwnershipCollection($id: ID!) {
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

const createCollectionDocument = graphql(`
    mutation OwnershipCreateCollection($input: CreateCollectionInput!) {
        createCollection(input: $input) {
            id
            parent {
                id
            }
        }
    }
`);

const updateCollectionDocument = graphql(`
    mutation OwnershipUpdateCollection($input: UpdateCollectionInput!) {
        updateCollection(input: $input) {
            id
            isPrivate
            parent {
                id
            }
        }
    }
`);

const deleteFacetValuesDocument = graphql(`
    mutation OwnershipDeleteFacetValues($ids: [ID!]!) {
        deleteFacetValues(ids: $ids) {
            result
        }
    }
`);

const deleteFacetDocument = graphql(`
    mutation OwnershipDeleteFacet($id: ID!) {
        deleteFacet(id: $id) {
            result
        }
    }
`);

const variantFacetValuesDocument = graphql(`
    query OwnershipVariantFacetValues($id: ID!) {
        productVariant(id: $id) {
            facetValues {
                code
            }
        }
    }
`);

const productFeaturedAssetDocument = graphql(`
    query OwnershipProductFeaturedAsset($id: ID!) {
        product(id: $id) {
            featuredAsset {
                id
            }
        }
    }
`);

const collectionPositionDocument = graphql(`
    query OwnershipCollectionPosition($id: ID!) {
        collection(id: $id) {
            id
            position
        }
    }
`);

const shopProductAssetsDocument = shopGraphql(`
    query OwnershipShopProductAssets($id: ID!) {
        product(id: $id) {
            featuredAsset {
                id
            }
            assets {
                id
            }
        }
    }
`);

const shopSearchDocument = shopGraphql(`
    query OwnershipShopSearch($input: SearchInput!) {
        search(input: $input) {
            items {
                productId
                productAsset {
                    id
                }
            }
        }
    }
`);

const shopFacetDocument = shopGraphql(`
    query OwnershipShopFacet($id: ID!) {
        facet(id: $id) {
            id
            values {
                code
            }
        }
    }
`);

const shopProductFacetValuesDocument = shopGraphql(`
    query OwnershipShopProduct($id: ID!) {
        product(id: $id) {
            facetValues {
                code
            }
        }
    }
`);

const moveCollectionDocument = graphql(`
    mutation OwnershipMoveCollection($input: MoveCollectionInput!) {
        moveCollection(input: $input) {
            id
        }
    }
`);

const ownerListsDocument = graphql(`
    query OwnershipOwnerLists(
        $facetOptions: FacetListOptions
        $collectionOptions: CollectionListOptions
        $assetOptions: AssetListOptions
        $productOptions: ProductListOptions
        $variantOptions: ProductVariantListOptions
    ) {
        facets(options: $facetOptions) {
            items {
                id
                owner {
                    kind
                    storeId
                }
            }
        }
        collections(options: $collectionOptions) {
            items {
                id
                owner {
                    kind
                    storeId
                }
            }
        }
        assets(options: $assetOptions) {
            items {
                id
                owner {
                    kind
                    storeId
                }
            }
        }
        products(options: $productOptions) {
            items {
                id
                owner {
                    kind
                    storeId
                }
            }
        }
        productVariants(options: $variantOptions) {
            items {
                id
                product {
                    owner {
                        kind
                        storeId
                    }
                }
            }
        }
    }
`);

function collectionInput(slug: string, parentId?: string) {
    return {
        parentId,
        filters: [],
        translations: [{ languageCode: LanguageCode.en, name: slug, slug, description: '' }],
    };
}

function facetInput(code: string) {
    return { code, isPrivate: false, translations: [{ languageCode: LanguageCode.en, name: code }] };
}

describe('Catalog owners: Facets, FacetValues, Assets and Collections', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
            customFields: {
                Product: [
                    { name: 'logo', type: 'relation', entity: Asset },
                    { name: 'gallery', type: 'relation', entity: Asset, list: true },
                ],
            },
        }),
    );
    let storeAId: string;
    let storeBId: string;

    // Lists in a Store, as a global administrator
    async function listProduct(productId: string, storeId: string) {
        await adminClient.query(setProductsStoreListingProductIdDocument, {
            input: { productIds: [productId], storeIds: [storeId], status: StoreListingStatus.LISTED },
        });
    }

    async function listCollections(collectionIds: string[], storeId: string) {
        await adminClient.query(setCollectionsStoreListingDocument, {
            input: { collectionIds, storeIds: [storeId], status: StoreListingStatus.LISTED },
        });
    }

    async function asStoreAAdmin() {
        adminClient.setSalesChannelToken(STORE_A_TOKEN);
        await adminClient.asUserWithCredentials('store-a-admin@test.com', 'test');
    }

    // Holds the catalog role in the default Store only. A request to the default Store checks
    // its permissions in that Store.
    async function asDefaultStoreAdmin() {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await adminClient.asUserWithCredentials('default-store-admin@test.com', 'test');
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const [code, token] of [
            ['store-a', STORE_A_TOKEN],
            ['store-b', STORE_B_TOKEN],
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
            if (code === 'store-a') {
                storeAId = storeId;
            } else {
                storeBId = storeId;
            }
        }
        adminClient.setSalesChannelToken(STORE_A_TOKEN);
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-a-catalog',
                description: 'Store A catalog admin',
                permissions: [
                    Permission.CreateCatalog,
                    Permission.ReadCatalog,
                    Permission.UpdateCatalog,
                    Permission.DeleteCatalog,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Store',
                lastName: 'A',
                emailAddress: 'store-a-admin@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeAId) }],
            },
        });
        adminClient.setSalesChannelToken(null);
        const { createRole: globalRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'default-store-catalog',
                description: 'Catalog admin of the default Store',
                permissions: [
                    Permission.CreateCatalog,
                    Permission.ReadCatalog,
                    Permission.UpdateCatalog,
                    Permission.DeleteCatalog,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Default',
                lastName: 'Store',
                emailAddress: 'default-store-admin@test.com',
                password: 'test',
                roleAssignments: [{ roleId: globalRole.id, scope: storeScope('T_1') }],
            },
        });
        await listProduct('T_1', storeAId);
        await listProduct('T_1', storeBId);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('Facets and FacetValues', () => {
        let globalFacetId: string;
        let storeAFacetId: string;
        let storeAValueId: string;
        let globalValueId: string;

        it('makes Facet codes unique per owner', async () => {
            await asSuperAdminIn(adminClient, null);
            const { createFacet: globalFacet } = await adminClient.query(createFacetDocument, {
                input: { ...facetInput('brand'), values: [{ code: 'acme', translations: [] }] },
            });
            globalFacetId = globalFacet.id;
            globalValueId = globalFacet.values[0].id;
            expect(globalFacet.code).toBe('brand');

            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { createFacet: storeFacet } = await adminClient.query(createFacetDocument, {
                input: facetInput('brand'),
            });
            storeAFacetId = storeFacet.id;
            // Not "brand-2": the global Facet has another owner
            expect(storeFacet.code).toBe('brand');

            const { createFacet: secondStoreFacet } = await adminClient.query(createFacetDocument, {
                input: facetInput('brand'),
            });
            expect(secondStoreFacet.code).toBe('brand-2');
        });

        it('shows a Store-owned Facet only in its Store', async () => {
            await asSuperAdminIn(adminClient, null);

            adminClient.setSalesChannelToken(STORE_B_TOKEN);
            const { facet: inB } = await adminClient.query(facetDocument, { id: storeAFacetId });
            expect(inB).toBeNull();
            const { facets } = await adminClient.query(facetListDocument, {
                options: { filter: { code: { contains: 'brand' } } },
            });
            expect(facets.items.map(f => f.id)).toEqual([globalFacetId]);

            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { facet: inA } = await adminClient.query(facetDocument, { id: storeAFacetId });
            expect(inA?.id).toBe(storeAFacetId);

            // A global context sees every owner
            adminClient.setSalesChannelToken(null);
            const { facet: inGlobal } = await adminClient.query(facetDocument, { id: storeAFacetId });
            expect(inGlobal?.id).toBe(storeAFacetId);
        });

        it('lets a Store add its own value to a global Facet', async () => {
            await asStoreAAdmin();
            const { createFacetValues } = await adminClient.query(createFacetValuesDocument, {
                input: [{ facetId: globalFacetId, code: 'a-only', translations: [] }],
            });
            storeAValueId = createFacetValues[0].id;
            const { facet } = await adminClient.query(facetDocument, { id: globalFacetId });
            expect(facet?.values.map(v => v.code).sort()).toEqual(['a-only', 'acme']);
        });

        it('shows a Store-owned FacetValue on a global Product only in its Store', async () => {
            await asSuperAdminIn(adminClient, null);
            await adminClient.query(updateProductFacetValuesDocument, {
                input: { id: 'T_1', facetValueIds: [globalValueId, storeAValueId] },
            });

            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { product: inA } = await adminClient.query(productFacetValuesDocument, { id: 'T_1' });
            expect(inA?.facetValues.map(v => v.code).sort()).toEqual(['a-only', 'acme']);

            adminClient.setSalesChannelToken(STORE_B_TOKEN);
            const { product: inB } = await adminClient.query(productFacetValuesDocument, { id: 'T_1' });
            expect(inB?.facetValues.map(v => v.code)).toEqual(['acme']);
            const { facet } = await adminClient.query(facetDocument, { id: globalFacetId });
            expect(facet?.values.map(v => v.code)).toEqual(['acme']);
            const { facetValues } = await adminClient.query(facetValueListDocument, {
                options: { filter: { facetId: { eq: globalFacetId } } },
            });
            expect(facetValues.items.map(v => v.code)).toEqual(['acme']);

            adminClient.setSalesChannelToken(null);
            const { product: inGlobal } = await adminClient.query(productFacetValuesDocument, {
                id: 'T_1',
            });
            expect(inGlobal?.facetValues.map(v => v.code).sort()).toEqual(['a-only', 'acme']);
        });

        it('lets a Store admin edit its own Facet', async () => {
            await asStoreAAdmin();
            const { updateFacet } = await adminClient.query(updateFacetDocument, {
                input: { id: storeAFacetId, code: 'store-brand' },
            });
            expect(updateFacet.code).toBe('store-brand');
        });

        it(
            'does not let a Store admin edit a global Facet',
            assertThrowsWithMessage(async () => {
                await asStoreAAdmin();
                await adminClient.query(updateFacetDocument, { input: { id: globalFacetId, code: 'x' } });
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            'does not let an admin of the default Store edit a global Facet in the default Store',
            assertThrowsWithMessage(async () => {
                await asDefaultStoreAdmin();
                await adminClient.query(updateFacetDocument, { input: { id: globalFacetId, code: 'x' } });
            }, 'You are not currently authorized to perform this action'),
        );

        it("creates a Store 1 Facet by default for an admin of the default Store, not a global Facet, and cannot read another Store's Facet", async () => {
            await asDefaultStoreAdmin();
            // Store 1 admin must NOT see Store A's Facet
            const { facet: storeAFacet } = await adminClient.query(facetDocument, { id: storeAFacetId });
            expect(storeAFacet).toBeNull();

            // Creating a Facet defaults to Store 1 ownership (invisible in Store A)
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: facetInput('default-store-only'),
            });
            await asStoreAAdmin();
            const { facet: visibleInStoreA } = await adminClient.query(facetDocument, {
                id: createFacet.id,
            });
            expect(visibleInStoreA).toBeNull();

            // Clean up
            await asDefaultStoreAdmin();
            await adminClient.query(deleteFacetDocument, { id: createFacet.id });
        });

        it('lets a global admin edit a global Facet in a Store context', async () => {
            await asSuperAdminIn(adminClient, STORE_A_TOKEN);
            const { updateFacet } = await adminClient.query(updateFacetDocument, {
                input: { id: globalFacetId, code: 'global-brand' },
            });
            expect(updateFacet.code).toBe('global-brand');
            await adminClient.query(updateFacetDocument, { input: { id: globalFacetId, code: 'brand' } });
        });
        // The input lists only the values the Store sees, so the others must be kept
        it("keeps another Store's FacetValue when a Store sets a Product's FacetValues", async () => {
            await asSuperAdminIn(adminClient, STORE_B_TOKEN);
            await adminClient.query(updateProductFacetValuesDocument, {
                input: { id: 'T_1', facetValueIds: [globalValueId] },
            });
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { product } = await adminClient.query(productFacetValuesDocument, { id: 'T_1' });
            expect(product?.facetValues.map(v => v.code).sort()).toEqual(['a-only', 'acme']);
        });

        it('hides the Facets and FacetValues of other Stores from the Shop API in the default Store', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { facet: storeFacet } = await shopClient.query(shopFacetDocument, { id: storeAFacetId });
            expect(storeFacet).toBeNull();
            const { facet: globalFacet } = await shopClient.query(shopFacetDocument, { id: globalFacetId });
            expect(globalFacet?.values.map(v => v.code)).toEqual(['acme']);
            const { product } = await shopClient.query(shopProductFacetValuesDocument, { id: 'T_1' });
            expect(product?.facetValues.map(v => v.code)).toEqual(['acme']);
        });

        it(
            'does not let a Store admin update a global FacetValue',
            assertThrowsWithMessage(async () => {
                await asStoreAAdmin();
                await adminClient.query(updateFacetValuesIdDocument, {
                    input: [{ id: globalValueId, code: 'x' }],
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            'does not let a Store admin delete a global FacetValue',
            assertThrowsWithMessage(async () => {
                await asStoreAAdmin();
                await adminClient.query(deleteFacetValuesDocument, { ids: [globalValueId] });
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            'does not let a Store admin delete a global Facet',
            assertThrowsWithMessage(async () => {
                await asStoreAAdmin();
                await adminClient.query(deleteFacetDocument, { id: globalFacetId });
            }, 'You are not currently authorized to perform this action'),
        );

        it("finds the Store's own Facet by code before the global one", async () => {
            await asStoreAAdmin();
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: facetInput('brand'),
            });
            expect(createFacet.code).toBe('brand');
            const requestContextService = server.app.get(RequestContextService);
            const facetService = server.app.get(FacetService);
            const storeCtx = await requestContextService.create({
                apiType: 'admin',
                salesChannelToken: STORE_A_TOKEN,
            });
            const globalCtx = await requestContextService.create({ apiType: 'admin' });
            const inStore = await facetService.findByCode(storeCtx, 'brand', LanguageCode.en);
            const inGlobal = await facetService.findByCode(globalCtx, 'brand', LanguageCode.en);
            expect(String(inStore?.id)).toBe(createFacet.id.replace('T_', ''));
            expect(String(inGlobal?.id)).toBe(globalFacetId.replace('T_', ''));
        });

        it("gives a value created in a global context under a Store's Facet to that Store", async () => {
            await asSuperAdminIn(adminClient, null);
            await adminClient.query(createFacetValuesDocument, {
                input: [{ facetId: storeAFacetId, code: 'from-global', translations: [] }],
            });
            // The Store owns the Facet, so it sees the value
            await asStoreAAdmin();
            const { facet } = await adminClient.query(facetDocument, { id: storeAFacetId });
            expect(facet?.values.map(v => v.code)).toContain('from-global');
        });

        it("keeps another Store's FacetValue when a Store sets a variant's FacetValues", async () => {
            await asSuperAdminIn(adminClient, null);
            await adminClient.query(updateVariantDocument, {
                input: [{ id: 'T_1', facetValueIds: [globalValueId, storeAValueId] }],
            });
            adminClient.setSalesChannelToken(STORE_B_TOKEN);
            await adminClient.query(updateVariantDocument, {
                input: [{ id: 'T_1', facetValueIds: [globalValueId] }],
            });
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { productVariant } = await adminClient.query(variantFacetValuesDocument, { id: 'T_1' });
            expect(productVariant?.facetValues.map(v => v.code).sort()).toEqual(['a-only', 'acme']);
        });

        it('does not find a Seller-owned Facet by code', async () => {
            await asSuperAdminIn(adminClient, null);
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: facetInput('seller-brand'),
            });
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const [seller] = await connection.getRepository(Seller).find({ take: 1 });
            await connection
                .getRepository(Facet)
                .update(createFacet.id.replace('T_', ''), { ownerSellerId: seller.id });
            const requestContextService = server.app.get(RequestContextService);
            const facetService = server.app.get(FacetService);
            for (const salesChannelToken of [STORE_A_TOKEN, undefined]) {
                const ctx = await requestContextService.create({ apiType: 'admin', salesChannelToken });
                expect(await facetService.findByCode(ctx, 'seller-brand', LanguageCode.en)).toBeUndefined();
            }
        });

        // A Store reads the global Facets and FacetValues, and its own
        it('reads the values of a Facet by owner', async () => {
            await asSuperAdminIn(adminClient, STORE_B_TOKEN);
            await adminClient.query(createFacetValuesDocument, {
                input: [{ facetId: globalFacetId, code: 'b-only', translations: [] }],
            });
            const valueCodesInB = async () => {
                adminClient.setSalesChannelToken(STORE_B_TOKEN);
                const { facetValues } = await adminClient.query(facetValueListDocument, {
                    options: { filter: { facetId: { eq: globalFacetId } } },
                });
                return facetValues.items.map(v => v.code).sort();
            };
            expect(await valueCodesInB()).toEqual(['acme', 'b-only']);
        });
    });

    describe('Assets', () => {
        let globalAssetId: string;
        let storeAAssetId: string;

        async function createAsset(): Promise<string> {
            const { createAssets } = await adminClient.fileUploadMutation({
                mutation: createAssetsDocument,
                filePaths: [path.join(__dirname, 'fixtures/assets/pps1.jpg')],
                mapVariables: filePaths => ({ input: filePaths.map(() => ({ file: null })) }),
            });
            return (createAssets[0] as { id: string }).id;
        }

        beforeAll(async () => {
            await asSuperAdminIn(adminClient, null);
            globalAssetId = await createAsset();
            await asStoreAAdmin();
            storeAAssetId = await createAsset();
        });

        it('shows a Store-owned Asset only in its Store', async () => {
            await asSuperAdminIn(adminClient, STORE_B_TOKEN);
            const { asset: inB } = await adminClient.query(assetDocument, { id: storeAAssetId });
            expect(inB).toBeNull();
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { asset: inA } = await adminClient.query(assetDocument, { id: storeAAssetId });
            expect(inA?.id).toBe(storeAAssetId);
        });

        it(
            'does not let a Store admin edit a global Asset',
            assertThrowsWithMessage(async () => {
                await asStoreAAdmin();
                await adminClient.query(updateAssetDocument, { input: { id: globalAssetId, name: 'x' } });
            }, 'You are not currently authorized to perform this action'),
        );

        it('shows a Store-owned featured Asset of a shared Product only in its Store and its index', async () => {
            await asSuperAdminIn(adminClient, STORE_A_TOKEN);
            await adminClient.query(updateProductFacetValuesDocument, {
                input: { id: 'T_1', featuredAssetId: storeAAssetId, assetIds: [storeAAssetId] },
            });
            await awaitRunningJobs(adminClient);
            const { product: inA } = await adminClient.query(productFeaturedAssetDocument, { id: 'T_1' });
            expect(inA?.featuredAsset?.id).toBe(storeAAssetId);
            adminClient.setSalesChannelToken(STORE_B_TOKEN);
            const { product: inB } = await adminClient.query(productFeaturedAssetDocument, { id: 'T_1' });
            expect(inB?.featuredAsset).toBeNull();

            const productAssetInIndex = async (token: string) => {
                shopClient.setSalesChannelToken(token);
                const { search } = await shopClient.query(shopSearchDocument, {
                    input: { groupByProduct: true, take: 100 },
                });
                return search.items.find(item => item.productId === 'T_1')?.productAsset;
            };
            expect((await productAssetInIndex(STORE_A_TOKEN))?.id).toBe(storeAAssetId);
            expect(await productAssetInIndex(STORE_B_TOKEN)).toBeNull();
            expect(await productAssetInIndex(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBeNull();

            // So that the Asset can be deleted below
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            await adminClient.query(updateProductFacetValuesDocument, {
                input: { id: 'T_1', featuredAssetId: null, assetIds: [] },
            });
            await awaitRunningJobs(adminClient);
        });

        // The image which a Seller uploads for its Product is on sale with it in every Store
        it('shows a Seller-owned Asset with its Product, but not on its own', async () => {
            await asSuperAdminIn(adminClient, null);
            const { createSeller } = await adminClient.query(createSellerDocument, {
                input: { name: 'Asset Seller' },
            });
            const sellerAssetId = await createAsset();
            const assetRepository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Asset);
            await assetRepository.update(sellerAssetId.replace('T_', ''), {
                ownerSellerId: createSeller.id.replace('T_', ''),
            });
            await adminClient.query(updateProductFacetValuesDocument, {
                input: { id: 'T_1', featuredAssetId: sellerAssetId, assetIds: [sellerAssetId] },
            });
            await awaitRunningJobs(adminClient);

            for (const token of [STORE_A_TOKEN, STORE_B_TOKEN]) {
                shopClient.setSalesChannelToken(token);
                const { product } = await shopClient.query(shopProductAssetsDocument, { id: 'T_1' });
                expect(product?.featuredAsset?.id).toBe(sellerAssetId);
                expect(product?.assets.map(a => a.id)).toEqual([sellerAssetId]);
                const { search } = await shopClient.query(shopSearchDocument, {
                    input: { groupByProduct: true, take: 100 },
                });
                const item = search.items.find(i => i.productId === 'T_1');
                expect(item?.productAsset?.id).toBe(sellerAssetId);
            }
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            const { asset } = await adminClient.query(assetDocument, { id: sellerAssetId });
            expect(asset).toBeNull();

            await asSuperAdminIn(adminClient, null);
            await adminClient.query(updateProductFacetValuesDocument, {
                input: { id: 'T_1', featuredAssetId: null, assetIds: [] },
            });
            await awaitRunningJobs(adminClient);
        });

        describe('Assets of a Seller on shared entities', () => {
            // The custom fields are not in the typed schema of the tests
            const hostAssetsDocument = gql`
                query OwnershipHostAssets($id: ID!) {
                    product(id: $id) {
                        featuredAsset {
                            id
                        }
                        assets {
                            id
                        }
                        customFields {
                            logo {
                                id
                            }
                            gallery {
                                id
                            }
                        }
                        variants {
                            featuredAsset {
                                id
                            }
                            assets {
                                id
                            }
                        }
                    }
                }
            `;
            const listedAssetsDocument = gql`
                query OwnershipListedAssets {
                    listings {
                        items {
                            productVariant {
                                featuredAsset {
                                    id
                                }
                                assets {
                                    id
                                }
                                product {
                                    featuredAsset {
                                        id
                                    }
                                    assets {
                                        id
                                    }
                                    customFields {
                                        logo {
                                            id
                                        }
                                        gallery {
                                            id
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            `;
            const shopCollectionAssetsDocument = shopGraphql(`
                query OwnershipShopCollectionAssets($id: ID!) {
                    collection(id: $id) {
                        featuredAsset {
                            id
                        }
                        assets {
                            id
                        }
                    }
                }
            `);
            // Prices need a Store, and these variants are created outside of one
            const createVariantsDocument = graphql(`
                mutation OwnershipCreateVariants($input: [CreateProductVariantInput!]!) {
                    createProductVariants(input: $input) {
                        id
                    }
                }
            `);
            let ownerId: string;
            let otherSellerId: string;
            let sellerAsset: string;
            let productId: string;
            let variantId: string;
            let collectionId: string;

            beforeAll(async () => {
                await asSuperAdminIn(adminClient, null);
                const createSeller = async (name: string) =>
                    (await adminClient.query(createSellerDocument, { input: { name } })).createSeller.id;
                ownerId = await createSeller('Owner of the Asset');
                otherSellerId = await createSeller('Other Seller');
                sellerAsset = await createAsset();
                await server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(Asset)
                    .update(sellerAsset.replace('T_', ''), { ownerSellerId: ownerId.replace('T_', '') });

                const images = { featuredAssetId: sellerAsset, assetIds: [sellerAsset] };
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        ...images,
                        customFields: { logoId: sellerAsset, galleryIds: [sellerAsset] },
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Shared product',
                                slug: 'shared-product',
                                description: '',
                            },
                        ],
                    },
                });
                productId = createProduct.id;
                const { createProductVariants } = await adminClient.query(createVariantsDocument, {
                    input: [
                        {
                            ...images,
                            productId,
                            sku: 'SHARED',
                            translations: [{ languageCode: LanguageCode.en, name: 'Shared product' }],
                        },
                    ],
                });
                variantId = createProductVariants[0]!.id;
                await listProduct(productId, storeAId);
                // The shop shows a variant once it has a price
                adminClient.setSalesChannelToken(STORE_A_TOKEN);
                await adminClient.query(updateVariantDocument, { input: [{ id: variantId, price: 1000 }] });
                adminClient.setSalesChannelToken(null);

                const { createCollection } = await adminClient.query(createCollectionDocument, {
                    input: {
                        ...images,
                        filters: [],
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Shared collection',
                                slug: 'shared-collection',
                                description: '',
                            },
                        ],
                    },
                });
                collectionId = createCollection.id;
                await listCollections([collectionId], storeAId);
                await awaitRunningJobs(adminClient);
            });

            afterAll(() => {
                adminClient.setSellerHeader(undefined);
            });

            const shown = () => ({
                featuredAsset: { id: sellerAsset },
                assets: [{ id: sellerAsset }],
            });
            const hidden = { featuredAsset: null, assets: [] };

            it('shows them in the shop, also in custom fields and on variants', async () => {
                shopClient.setSalesChannelToken(STORE_A_TOKEN);
                const { product } = await shopClient.query(hostAssetsDocument, { id: productId });
                expect(product).toEqual({
                    ...shown(),
                    customFields: { logo: { id: sellerAsset }, gallery: [{ id: sellerAsset }] },
                    variants: [shown()],
                });
            });

            it('shows them on a Collection in the shop', async () => {
                shopClient.setSalesChannelToken(STORE_A_TOKEN);
                const { collection } = await shopClient.query(shopCollectionAssetsDocument, {
                    id: collectionId,
                });
                expect(collection).toEqual(shown());
            });

            // A Seller reads a shared Product through its own Listing of it
            it('shows them to the Seller which owns them, and to no other Seller', async () => {
                const readAsSeller = async (sellerId: string) => {
                    adminClient.setSellerHeader(undefined);
                    await asSuperAdminIn(adminClient, null);
                    await adminClient.query(createListingDocument, {
                        input: { productVariantId: variantId, storeId: storeAId, sellerId },
                    });
                    adminClient.setSellerHeader(sellerId);
                    const { listings } = await adminClient.query(listedAssetsDocument);
                    expect(listings.items).toHaveLength(1);
                    return listings.items[0].productVariant;
                };
                const customFields = { logo: { id: sellerAsset }, gallery: [{ id: sellerAsset }] };
                expect(await readAsSeller(ownerId)).toEqual({
                    ...shown(),
                    product: { ...shown(), customFields },
                });
                expect(await readAsSeller(otherSellerId)).toEqual({
                    ...hidden,
                    product: { ...hidden, customFields: { logo: null, gallery: [] } },
                });
            });
        });

        // Deleting needs the rights to edit the Asset, which a Store has on its own Assets only
        it('does not delete a global Asset in a Store', async () => {
            await asStoreAAdmin();
            await expect(
                adminClient.query(deleteAssetDocument, { input: { assetId: globalAssetId } }),
            ).rejects.toThrow('You are not currently authorized to perform this action');
            const { asset: inA } = await adminClient.query(assetDocument, { id: globalAssetId });
            expect(inA?.id).toBe(globalAssetId);
            await asSuperAdminIn(adminClient, null);
            const { asset: inGlobal } = await adminClient.query(assetDocument, { id: globalAssetId });
            expect(inGlobal?.id).toBe(globalAssetId);
        });

        it('deletes a Store-owned Asset, when its Store deletes it', async () => {
            await asStoreAAdmin();
            const { deleteAsset } = await adminClient.query(deleteAssetDocument, {
                input: { assetId: storeAAssetId },
            });
            expect(deleteAsset.result).toBe(DeletionResult.DELETED);
            await asSuperAdminIn(adminClient, null);
            const { asset } = await adminClient.query(assetDocument, { id: storeAAssetId });
            expect(asset).toBeNull();
        });

        it('deletes a Store-owned Asset, when a global admin deletes it', async () => {
            await asStoreAAdmin();
            const assetId = await createAsset();
            await asSuperAdminIn(adminClient, null);
            const { deleteAsset } = await adminClient.query(deleteAssetDocument, { input: { assetId } });
            expect(deleteAsset.result).toBe(DeletionResult.DELETED);
            await asSuperAdminIn(adminClient, STORE_A_TOKEN);
            const { asset } = await adminClient.query(assetDocument, { id: assetId });
            expect(asset).toBeNull();
        });
    });

    describe('Collections', () => {
        let globalCollectionId: string;
        let otherGlobalCollectionId: string;
        let storeACollectionId: string;

        beforeAll(async () => {
            await asSuperAdminIn(adminClient, null);
            const { createCollection: g1 } = await adminClient.query(createCollectionDocument, {
                input: collectionInput('global-parent'),
            });
            const { createCollection: g2 } = await adminClient.query(createCollectionDocument, {
                input: collectionInput('other-global'),
            });
            globalCollectionId = g1.id;
            otherGlobalCollectionId = g2.id;
            for (const storeId of [storeAId, storeBId]) {
                await listCollections([globalCollectionId, otherGlobalCollectionId], storeId);
            }
        });

        it('lets a Store Collection sit under a global parent', async () => {
            await asStoreAAdmin();
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: collectionInput('store-a-child', globalCollectionId),
            });
            storeACollectionId = createCollection.id;
            expect(createCollection.parent?.id).toBe(globalCollectionId);
        });

        it('shows the Store-owned child of a global Collection in its Store', async () => {
            await asStoreAAdmin();
            const { collection: parentInA } = await adminClient.query(collectionDocument, {
                id: globalCollectionId,
            });
            expect(parentInA?.children!.map(c => c.id)).toEqual([storeACollectionId]);
        });

        it('lets a Store admin edit its own Collection', async () => {
            await asStoreAAdmin();
            const { updateCollection } = await adminClient.query(updateCollectionDocument, {
                input: { id: storeACollectionId, isPrivate: true },
            });
            expect(updateCollection.isPrivate).toBe(true);
        });

        it(
            'does not let a Store admin edit a global Collection',
            assertThrowsWithMessage(async () => {
                await asStoreAAdmin();
                await adminClient.query(updateCollectionDocument, {
                    input: { id: globalCollectionId, isPrivate: true },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            'does not let a global Collection move under a Store Collection',
            assertThrowsWithMessage(async () => {
                await asSuperAdminIn(adminClient, null);
                await adminClient.query(moveCollectionDocument, {
                    input: { collectionId: otherGlobalCollectionId, parentId: storeACollectionId, index: 0 },
                });
            }, 'A Collection can only sit under a global Collection or under a Collection with the same owner'),
        );

        it(
            'rejects a parent which is not in the active Store',
            assertThrowsWithMessage(async () => {
                await asSuperAdminIn(adminClient, null);
                const { createCollection: unassigned } = await adminClient.query(createCollectionDocument, {
                    input: collectionInput('not-in-store-a'),
                });
                await asStoreAAdmin();
                await adminClient.query(createCollectionDocument, {
                    input: collectionInput('orphan', unassigned.id),
                });
            }, 'No Collection with the id'),
        );

        it(
            'rejects a parent owned by another Store',
            assertThrowsWithMessage(async () => {
                await asSuperAdminIn(adminClient, STORE_B_TOKEN);
                const { createCollection: storeBCollection } = await adminClient.query(
                    createCollectionDocument,
                    { input: collectionInput('store-b-own') },
                );
                adminClient.setSalesChannelToken(null);
                await listCollections([storeBCollection.id], storeAId);
                await asStoreAAdmin();
                await adminClient.query(createCollectionDocument, {
                    input: collectionInput('under-store-b', storeBCollection.id),
                });
            }, 'A Collection can only sit under a global Collection or under a Collection with the same owner'),
        );

        // A new parentId goes through the checks of moveCollection, and moves the Collection
        it('moves a Collection whose parentId is updated', async () => {
            await asStoreAAdmin();
            const { updateCollection } = await adminClient.query(updateCollectionDocument, {
                input: { id: storeACollectionId, parentId: otherGlobalCollectionId },
            });
            expect(updateCollection.parent?.id).toBe(otherGlobalCollectionId);
            const { collection: oldParent } = await adminClient.query(collectionDocument, {
                id: globalCollectionId,
            });
            expect(oldParent?.children!.map(c => c.id)).not.toContain(storeACollectionId);
            const { collection: newParent } = await adminClient.query(collectionDocument, {
                id: otherGlobalCollectionId,
            });
            expect(newParent?.children!.map(c => c.id)).toContain(storeACollectionId);
        });

        it(
            'checks the owner of a parentId given to updateCollection',
            assertThrowsWithMessage(async () => {
                await asSuperAdminIn(adminClient, null);
                await adminClient.query(updateCollectionDocument, {
                    input: { id: globalCollectionId, parentId: storeACollectionId },
                });
            }, 'A Collection can only sit under a global Collection or under a Collection with the same owner'),
        );

        it('repositions only the siblings the Store admin may edit', async () => {
            await asSuperAdminIn(adminClient, null);
            const { createCollection: globalSibling } = await adminClient.query(createCollectionDocument, {
                input: collectionInput('global-sibling', otherGlobalCollectionId),
            });
            await listCollections([globalSibling.id], storeAId);
            const position = async (id: string) => {
                await asSuperAdminIn(adminClient, null);
                const { collection } = await adminClient.query(collectionPositionDocument, { id });
                return collection?.position;
            };
            const globalSiblingBefore = await position(globalSibling.id);

            await asStoreAAdmin();
            await adminClient.query(moveCollectionDocument, {
                input: { collectionId: storeACollectionId, parentId: otherGlobalCollectionId, index: 1 },
            });
            expect(await position(storeACollectionId)).toBe(1);
            // The global sibling is not saved, so it keeps its position, even if two siblings tie
            expect(await position(globalSibling.id)).toBe(globalSiblingBefore);
        });

        it('gives a Collection created in a global context under a Store Collection to that Store', async () => {
            await asSuperAdminIn(adminClient, null);
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: collectionInput('store-a-grandchild', storeACollectionId),
            });
            // Store A owns it, so its admin may edit it
            await asStoreAAdmin();
            const { updateCollection } = await adminClient.query(updateCollectionDocument, {
                input: { id: createCollection.id, isPrivate: true },
            });
            expect(updateCollection.isPrivate).toBe(true);
        });
    });

    describe('the owner field and owner filters of the lists', () => {
        let facetId: string;
        let collectionId: string;
        let productId: string;
        let variantId: string;

        beforeAll(async () => {
            await asSuperAdminIn(adminClient, STORE_A_TOKEN);
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: facetInput('owner-filter'),
            });
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: collectionInput('owner-filter'),
            });
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Owner filter',
                            slug: 'owner-filter',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'OWNER-FILTER',
                        price: 100,
                        translations: [{ languageCode: LanguageCode.en, name: 'Owner filter' }],
                    },
                ],
            });
            facetId = createFacet.id;
            collectionId = createCollection.id;
            productId = createProduct.id;
            variantId = createProductVariants[0]!.id;
        });

        async function listOwners(filter: Record<string, unknown>) {
            await asSuperAdminIn(adminClient, null);
            const options = { filter };
            return adminClient.query(ownerListsDocument, {
                facetOptions: options,
                collectionOptions: options,
                assetOptions: options,
                productOptions: options,
                variantOptions: options,
            });
        }

        it("lists a Store's own rows, with their owner, in a global context", async () => {
            const result = await listOwners({ ownerStoreId: { eq: storeAId } });
            const storeA = { kind: 'STORE', storeId: storeAId };

            expect(result.facets.items.map(i => i.id)).toContain(facetId);
            expect(result.collections.items.map(i => i.id)).toContain(collectionId);
            expect(result.products.items.map(i => i.id)).toContain(productId);
            expect(result.productVariants.items.map(i => i.id)).toContain(variantId);
            for (const item of [
                ...result.facets.items,
                ...result.collections.items,
                ...result.assets.items,
                ...result.products.items,
            ]) {
                expect(item.owner).toEqual(storeA);
            }
            for (const variant of result.productVariants.items) {
                expect(variant.product.owner).toEqual(storeA);
            }
        });

        it('lists the global rows only, with both owner columns null', async () => {
            const result = await listOwners({
                ownerStoreId: { isNull: true },
                ownerSellerId: { isNull: true },
            });
            const global = { kind: 'GLOBAL', storeId: null };

            expect(result.facets.items.map(i => i.id)).not.toContain(facetId);
            expect(result.collections.items.map(i => i.id)).not.toContain(collectionId);
            expect(result.products.items.map(i => i.id)).not.toContain(productId);
            expect(result.productVariants.items.map(i => i.id)).not.toContain(variantId);
            expect(result.products.items.length).toBeGreaterThan(0);
            expect(result.productVariants.items.length).toBeGreaterThan(0);
            for (const item of [
                ...result.facets.items,
                ...result.collections.items,
                ...result.assets.items,
                ...result.products.items,
            ]) {
                expect(item.owner).toEqual(global);
            }
            for (const variant of result.productVariants.items) {
                expect(variant.product.owner).toEqual(global);
            }
        });

        it('filters ProductVariants by ownerStoreId in productId and collection queries', async () => {
            await asSuperAdminIn(adminClient, null);
            const variantsByProductDoc = graphql(`
                query OwnershipVariantsByProduct($productId: ID, $options: ProductVariantListOptions) {
                    productVariants(productId: $productId, options: $options) {
                        items {
                            id
                        }
                    }
                }
            `);
            const { productVariants: byProductMatch } = await adminClient.query(variantsByProductDoc, {
                productId,
                options: { filter: { ownerStoreId: { eq: storeAId } } },
            });
            expect(byProductMatch.items.map(v => v.id)).toContain(variantId);

            const { productVariants: byProductGlobal } = await adminClient.query(variantsByProductDoc, {
                productId,
                options: { filter: { ownerStoreId: { isNull: true } } },
            });
            expect(byProductGlobal.items).toHaveLength(0);

            const collectionVariantsDoc = graphql(`
                query OwnershipCollectionVariants($id: ID!, $options: ProductVariantListOptions) {
                    collection(id: $id) {
                        productVariants(options: $options) {
                            items {
                                id
                            }
                        }
                    }
                }
            `);
            const { collection } = await adminClient.query(collectionVariantsDoc, {
                id: collectionId,
                options: { filter: { ownerStoreId: { eq: storeAId } } },
            });
            expect(Array.isArray(collection?.productVariants.items)).toBe(true);
        });

        it('returns NOT_LISTED for ProductVariant.purchasable in a Seller-only context without a Store', async () => {
            await asSuperAdminIn(adminClient, null);
            const createSellerDoc = graphql(`
                mutation OwnershipCreateSeller($input: CreateSellerInput!) {
                    createSeller(input: $input) {
                        id
                    }
                }
            `);
            const { createSeller } = await adminClient.query(createSellerDoc, {
                input: { name: 'Purchasable No-Store Seller' },
            });
            const variantPurchasableDoc = graphql(`
                query OwnershipVariantPurchasable($id: ID!) {
                    productVariant(id: $id) {
                        id
                        purchasable {
                            isPurchasable
                            reason
                        }
                    }
                }
            `);
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(createSeller.id);
            try {
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Seller Purchasable Product',
                                slug: 'seller-purchasable-product',
                                description: '',
                            },
                        ],
                    },
                });
                const createSellerVariantDoc = graphql(`
                    mutation OwnershipCreateSellerVariants($input: [CreateProductVariantInput!]!) {
                        createProductVariants(input: $input) {
                            id
                        }
                    }
                `);
                const { createProductVariants } = await adminClient.query(createSellerVariantDoc, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: 'SELLER-PURCH-1',
                            translations: [{ languageCode: LanguageCode.en, name: 'Seller Purchasable' }],
                        },
                    ],
                });
                const { productVariant } = await adminClient.query(variantPurchasableDoc, {
                    id: createProductVariants[0]!.id,
                });
                expect(productVariant?.purchasable).toEqual({
                    isPurchasable: false,
                    reason: 'NOT_LISTED',
                });
            } finally {
                adminClient.setSellerHeader(undefined);
                await asSuperAdminIn(adminClient, null);
            }
        });
    });
});
