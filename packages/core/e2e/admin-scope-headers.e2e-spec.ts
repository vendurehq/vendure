import { Query, Resolver } from '@nestjs/graphql';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, OwnerKind, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_SALES_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';
import {
    Allow,
    Ctx,
    Order,
    PluginCommonModule,
    RequestContext,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import {
    CreatedStore,
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
    createAdministratorDocument,
    createCollectionDocument,
    createFacetDocument,
    createFacetValueDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import { createListingDocument, MarketplaceFixture, setUpMarketplace } from './utils/marketplace-fixture';
import { sellerScope, storeScope } from './utils/role-scope';

const NOT_AUTHORIZED = 'You are not currently authorized to perform this action';
const PASSWORD = 'test-password';

/** Reports the scope of the request's context. Public, so that every scope can be read. */
@Resolver()
class ScopeProbeResolver {
    @Query()
    @Allow(Permission.Public)
    scopeProbe(@Ctx() ctx: RequestContext) {
        return {
            storeId: ctx.store?.id ?? null,
            sellerId: ctx.seller?.id ?? null,
            sellerName: ctx.seller?.name ?? null,
            isGlobal: ctx.isGlobal,
            isSellerContext: ctx.isSellerContext,
            canReadAsset: ctx.userHasPermissions([Permission.ReadAsset]),
        };
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    adminApiExtensions: {
        schema: gql`
            type ScopeProbe {
                storeId: ID
                sellerId: ID
                sellerName: String
                isGlobal: Boolean!
                isSellerContext: Boolean!
                canReadAsset: Boolean!
            }
            extend type Query {
                scopeProbe: ScopeProbe!
            }
        `,
        resolvers: [ScopeProbeResolver],
    },
})
class ScopeProbePlugin {}

interface ScopeProbe {
    storeId: string | null;
    sellerId: string | null;
    sellerName: string | null;
    isGlobal: boolean;
    isSellerContext: boolean;
    canReadAsset: boolean;
}

const scopeProbeDocument = gql`
    query ScopeProbe {
        scopeProbe {
            storeId
            sellerId
            sellerName
            isGlobal
            isSellerContext
            canReadAsset
        }
    }
`;

const createSellerDocument = gql`
    mutation CreateSellerForScopeHeaders($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`;

const createRoleWithOwnerDocument = gql`
    mutation CreateRoleWithOwner($input: CreateRoleInput!) {
        createRole(input: $input) {
            id
            owner {
                kind
                storeId
                sellerId
            }
        }
    }
`;

const marketProbeDocument = gql`
    query MarketsOfScopeHeaders {
        markets {
            items {
                id
                code
            }
        }
    }
`;

const createDraftOrderForReadsDocument = gql`
    mutation CreateDraftOrderForReads {
        createDraftOrder {
            id
        }
    }
`;

const createPromotionForReadsDocument = gql`
    mutation CreatePromotionForReads($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            ... on Promotion {
                id
            }
        }
    }
`;

const updatePromotionForReadsDocument = gql`
    mutation UpdatePromotionForReads($input: UpdatePromotionInput!) {
        updatePromotion(input: $input) {
            ... on Promotion {
                id
            }
        }
    }
`;

const createProductForReadsDocument = gql`
    mutation CreateProductForReads($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`;

const updateProductForReadsDocument = gql`
    mutation UpdateProductForReads($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
        }
    }
`;

const createVariantsForReadsDocument = gql`
    mutation CreateVariantsForReads($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`;

const updateVariantsForReadsDocument = gql`
    mutation UpdateVariantsForReads($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
            sku
        }
    }
`;

const createOptionGroupForReadsDocument = gql`
    mutation CreateOptionGroupForReads($input: CreateProductOptionGroupInput!) {
        createProductOptionGroup(input: $input) {
            id
            options {
                id
            }
        }
    }
`;

const addOptionGroupForReadsDocument = gql`
    mutation AddOptionGroupForReads($productId: ID!, $optionGroupId: ID!) {
        addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) {
            id
        }
    }
`;

const optionForReadsDocument = gql`
    query OptionForReads($variantId: ID!) {
        productVariant(id: $variantId) {
            options {
                id
                code
                group {
                    id
                    code
                }
            }
        }
    }
`;

const updateOptionForReadsDocument = gql`
    mutation UpdateOptionForReads($input: UpdateProductOptionInput!) {
        updateProductOption(input: $input) {
            id
            code
        }
    }
`;

const variantForReadsDocument = gql`
    query VariantForReads($id: ID!, $productId: ID!) {
        productVariant(id: $id) {
            id
            sku
            prices {
                currencyCode
                price
            }
            options {
                id
            }
        }
        productVariants(productId: $productId) {
            items {
                id
            }
        }
        product(id: $productId) {
            id
            variants {
                id
            }
        }
    }
`;

const collectionForReadsDocument = gql`
    query CollectionForReads($id: ID!) {
        collection(id: $id) {
            id
        }
    }
`;

const sellerReadsDocument = gql`
    query SellerReads {
        products {
            items {
                id
            }
        }
        promotions {
            items {
                id
            }
        }
        orders {
            items {
                id
            }
        }
        listings {
            items {
                id
            }
        }
    }
`;

const sellerFacetReadsDocument = gql`
    query SellerFacetReads(
        $codes: [String!]!
        $globalFacetId: ID!
        $globalFacetIdFilter: String!
        $storeFacetId: ID!
    ) {
        facets(options: { filter: { code: { in: $codes } } }) {
            items {
                code
            }
        }
        globalFacet: facet(id: $globalFacetId) {
            values {
                code
            }
        }
        storeFacet: facet(id: $storeFacetId) {
            id
        }
        facetValues(options: { filter: { facetId: { eq: $globalFacetIdFilter } } }) {
            items {
                code
            }
        }
    }
`;

const createProductWithFacetValuesDocument = gql`
    mutation CreateProductWithFacetValues($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
            facetValues {
                code
            }
        }
    }
`;

const updateProductFacetValuesDocument = gql`
    mutation UpdateProductFacetValues($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
            facetValues {
                code
            }
        }
    }
`;

const createVariantsWithFacetValuesDocument = gql`
    mutation CreateVariantsWithFacetValues($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
            facetValues {
                code
            }
        }
    }
`;

const updateFacetForSellerDocument = gql`
    mutation UpdateFacetForSeller($input: UpdateFacetInput!) {
        updateFacet(input: $input) {
            id
        }
    }
`;

const deleteFacetForSellerDocument = gql`
    mutation DeleteFacetForSeller($id: ID!) {
        deleteFacet(id: $id, force: true) {
            result
        }
    }
`;

const updateFacetValuesForSellerDocument = gql`
    mutation UpdateFacetValuesForSeller($input: [UpdateFacetValueInput!]!) {
        updateFacetValues(input: $input) {
            id
        }
    }
`;

const sellerReadByIdDocument = gql`
    query SellerReadById(
        $storeProductId: ID!
        $kettleId: ID!
        $sellerProductId: ID!
        $storePromotionId: ID!
        $sellerPromotionId: ID!
        $storeOrderId: ID!
        $otherSellerOrderId: ID!
        $sellerOrderId: ID!
        $otherListingId: ID!
        $ownListingId: ID!
    ) {
        storeProduct: product(id: $storeProductId) {
            id
        }
        kettle: product(id: $kettleId) {
            id
        }
        sellerProduct: product(id: $sellerProductId) {
            id
        }
        storePromotion: promotion(id: $storePromotionId) {
            id
        }
        sellerPromotion: promotion(id: $sellerPromotionId) {
            id
        }
        storeOrder: order(id: $storeOrderId) {
            id
        }
        otherSellerOrder: order(id: $otherSellerOrderId) {
            id
        }
        sellerOrder: order(id: $sellerOrderId) {
            id
        }
        otherListing: listing(id: $otherListingId) {
            id
        }
        ownListing: listing(id: $ownListingId) {
            id
        }
    }
`;

function promotionInput(name: string) {
    return {
        enabled: true,
        couponCode: `${name.toUpperCase()}-READS`,
        conditions: [],
        actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] }],
        translations: [{ languageCode: LanguageCode.en, name }],
    };
}

/**
 * The Store and Seller headers of the Admin API, which name the scope of a request, and checks
 * them against the administrator's role assignments. Part of the v4 Channel redesign. The Store of
 * a Channel has the Channel's id.
 */
describe('Admin API Store and Seller headers', () => {
    const { server, adminClient } = createTestEnvironment({
        ...testConfig(),
        plugins: [ScopeProbePlugin],
    });

    let storeA: CreatedStore;
    let storeB: CreatedStore;
    let sellerOneId: string;
    let sellerTwoId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        storeA = await createStore(adminClient, { code: 'store-a' });
        storeB = await createStore(adminClient, { code: 'store-b', currencyCode: CurrencyCode.EUR });
        await createMarket(adminClient, {
            storeId: storeB.storeId,
            code: 'ch',
            currencyCode: CurrencyCode.CHF,
        });

        sellerOneId = (
            await adminClient.query<{ createSeller: { id: string } }>(createSellerDocument, {
                input: { name: 'Seller One' },
            })
        ).createSeller.id;
        sellerTwoId = (
            await adminClient.query<{ createSeller: { id: string } }>(createSellerDocument, {
                input: { name: 'Seller Two' },
            })
        ).createSeller.id;

        const { createRole: storeRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-reader',
                description: 'Reads Assets and Markets',
                permissions: [Permission.ReadAsset, Permission.ReadMarket],
            },
        });
        const { createRole: sellerRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'seller-role-manager',
                description: 'Reads Assets and manages Roles',
                permissions: [Permission.ReadAsset, Permission.CreateRole, Permission.ReadRole],
            },
        });

        await createAdmin('store-admin-1', [{ roleId: storeRole.id, scope: storeScope('T_1') }]);
        await createAdmin('store-admin-a', [{ roleId: storeRole.id, scope: storeScope(storeA.storeId) }]);
        await createAdmin('store-admin-ab', [
            { roleId: storeRole.id, scope: storeScope(storeA.storeId) },
            { roleId: storeRole.id, scope: storeScope(storeB.storeId) },
        ]);
        await createAdmin('seller-admin-one', [{ roleId: sellerRole.id, scope: sellerScope(sellerOneId) }]);
        await createAdmin('seller-admin-both', [
            { roleId: sellerRole.id, scope: sellerScope(sellerOneId) },
            { roleId: sellerRole.id, scope: sellerScope(sellerTwoId) },
        ]);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    afterEach(async () => {
        adminClient.setStoreHeader(undefined);
        adminClient.setSellerHeader(undefined);
        adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);
        adminClient.setMarketCode(null);
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(null);
    });

    async function createAdmin(name: string, roleAssignments: Array<{ roleId: string; scope: any }>) {
        await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: `${name}@scope-headers.test`,
                firstName: name,
                lastName: 'Admin',
                password: PASSWORD,
                roleAssignments,
            },
        });
    }

    /** Logs in without any scope header or token, so each test names its own. */
    async function loginAs(name: string) {
        await adminClient.asUserWithCredentials(`${name}@scope-headers.test`, PASSWORD);
        adminClient.setChannelToken(null);
    }

    async function probe(): Promise<ScopeProbe> {
        const { scopeProbe } = await adminClient.query<{ scopeProbe: ScopeProbe }>(scopeProbeDocument);
        return scopeProbe;
    }

    describe('Store header', () => {
        it('fails for a Store in which the admin has no role assignment', async () => {
            await loginAs('store-admin-a');
            adminClient.setStoreHeader(storeB.storeId);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('fails for a Store which does not exist, also for a Store admin', async () => {
            await loginAs('store-admin-a');
            adminClient.setStoreHeader('T_9999');
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('lets a Store admin with two Stores switch between them', async () => {
            await loginAs('store-admin-ab');
            adminClient.setStoreHeader(storeA.storeId);
            expect(await probe()).toMatchObject({
                storeId: storeA.storeId,
                isGlobal: false,
                canReadAsset: true,
            });
            const { markets: marketsOfA } = await adminClient.query(marketProbeDocument);
            expect(marketsOfA.items.map((m: { id: string }) => m.id)).toEqual([storeA.defaultMarketId]);

            adminClient.setStoreHeader(storeB.storeId);
            expect(await probe()).toMatchObject({
                storeId: storeB.storeId,
                isGlobal: false,
                canReadAsset: true,
            });
            const { markets: marketsOfB } = await adminClient.query(marketProbeDocument);
            expect(marketsOfB.items.map((m: { code: string }) => m.code).sort()).toEqual(['ch', 'store-b']);
        });

        it('gives a global admin without a header a global context, as before', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            expect(await probe()).toMatchObject({
                isGlobal: true,
                isSellerContext: false,
                canReadAsset: true,
            });
        });

        it('gives a global admin the Store which the header names, and makes it non-global even for Store 1', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            adminClient.setStoreHeader(storeB.storeId);
            expect(await probe()).toMatchObject({
                storeId: storeB.storeId,
                isGlobal: false,
                isSellerContext: false,
            });
            adminClient.setStoreHeader('T_1');
            expect(await probe()).toMatchObject({
                storeId: 'T_1',
                isGlobal: false,
                isSellerContext: false,
            });
        });

        it('never treats a Store 1 admin as global, with or without headers', async () => {
            await loginAs('store-admin-1');
            // No headers at all: with several Stores, no Store, and so none of its permissions
            expect(await probe()).toMatchObject({
                storeId: null,
                isGlobal: false,
                canReadAsset: false,
            });
            // Explicit Store 1 header
            adminClient.setStoreHeader('T_1');
            expect(await probe()).toMatchObject({
                storeId: 'T_1',
                isGlobal: false,
                canReadAsset: true,
            });
            // Legacy default Channel token
            adminClient.setStoreHeader(undefined);
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            expect(await probe()).toMatchObject({
                storeId: 'T_1',
                isGlobal: false,
                canReadAsset: true,
            });
            // Cannot read Store B's Markets
            const { markets } = await adminClient.query(marketProbeDocument);
            expect(markets.items.map((m: { code: string }) => m.code)).not.toContain('ch');
        });

        it('accepts the SalesChannel token header, as the Store of that SalesChannel', async () => {
            await loginAs('store-admin-a');
            adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, storeA.token);
            expect(await probe()).toMatchObject({ storeId: storeA.storeId, canReadAsset: true });
        });

        it('does not read the vendure-token header of v3', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setHeader('vendure-token', storeA.token);
            try {
                expect(await probe()).toMatchObject({ isGlobal: true });
            } finally {
                adminClient.setHeader('vendure-token', null);
            }
        });

        it('refuses a Channel or SalesChannel token for a Store the admin does not cover', async () => {
            await loginAs('store-admin-a');
            adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, storeB.token);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
            adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);
            adminClient.setChannelToken(storeB.token);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('is ignored on a request without an active user, so that logging in works', async () => {
            await adminClient.asAnonymousUser();
            adminClient.setStoreHeader(storeB.storeId);
            expect(await probe()).toMatchObject({ isGlobal: true, canReadAsset: false });
            await adminClient.asUserWithCredentials('store-admin-a@scope-headers.test', PASSWORD);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('refuses a SalesChannel token of another Store with the Store header', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(storeB.token);
            adminClient.setStoreHeader(storeA.storeId);
            await expect(probe()).rejects.toThrow(
                `names no SalesChannel of the Store ${storeA.storeId.replace(/^T_/, '')}`,
            );
            adminClient.setChannelToken(storeA.token);
            expect(await probe()).toMatchObject({ storeId: storeA.storeId });
        });

        // A Market header which names a Market of another Store is refused
        it('refuses a Store admin a Market of another Store', async () => {
            await loginAs('store-admin-ab');
            adminClient.setStoreHeader(storeA.storeId);
            adminClient.setMarketCode('ch');
            await expect(probe()).rejects.toThrow('has no Market with the code "ch"');
            adminClient.setStoreHeader(storeB.storeId);
            const { markets } = await adminClient.query(marketProbeDocument);
            expect(markets.items.length).toBe(2);
        });
    });

    describe('Seller context', () => {
        it('gives an admin with one Seller assignment that Seller without a header', async () => {
            await loginAs('seller-admin-one');
            expect(await probe()).toMatchObject({
                sellerId: sellerOneId,
                sellerName: 'Seller One',
                isSellerContext: true,
                isGlobal: false,
                storeId: null,
                canReadAsset: true,
            });
        });

        it('needs the Seller header for an admin with two Seller assignments', async () => {
            await loginAs('seller-admin-both');
            expect(await probe()).toMatchObject({ isSellerContext: false, canReadAsset: false });
            adminClient.setSellerHeader(sellerTwoId);
            expect(await probe()).toMatchObject({
                sellerId: sellerTwoId,
                isSellerContext: true,
                canReadAsset: true,
            });
        });

        it('fails for a Seller which the admin does not cover', async () => {
            await loginAs('seller-admin-one');
            adminClient.setSellerHeader(sellerTwoId);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('fails for a Store in which the Seller has no approved Listing', async () => {
            await loginAs('seller-admin-one');
            adminClient.setStoreHeader(storeA.storeId);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('gives a global admin the Seller which the header names, but no Store where it does not sell', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            adminClient.setSellerHeader(sellerTwoId);
            expect(await probe()).toMatchObject({
                sellerId: sellerTwoId,
                storeId: null,
                isSellerContext: true,
                isGlobal: false,
            });
            // The kind of context decides: the Seller has no Listing in the Store
            adminClient.setStoreHeader(storeA.storeId);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('refuses a global admin in a Seller context a Collection or a FacetValue, which a Seller cannot own', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            adminClient.setStoreHeader(storeA.storeId);
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: {
                    code: 'scope-headers-facet',
                    isPrivate: false,
                    translations: [{ languageCode: LanguageCode.en, name: 'Scope headers' }],
                },
            });
            adminClient.setStoreHeader(undefined);
            adminClient.setSellerHeader(sellerOneId);
            // CreateCollection and CreateFacet do not apply to a Seller, also through a global
            // assignment. The services refuse a Seller owner too.
            await expect(
                adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Seller collection',
                                slug: 'seller-collection',
                                description: '',
                            },
                        ],
                        filters: [],
                    },
                }),
            ).rejects.toThrow(NOT_AUTHORIZED);
            await expect(
                adminClient.query(createFacetValueDocument, {
                    input: {
                        facetId: createFacet.id,
                        code: 'seller-value',
                        translations: [{ languageCode: LanguageCode.en, name: 'Seller value' }],
                    },
                }),
            ).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('makes a Role created in a Seller context owned by the Seller', async () => {
            await loginAs('seller-admin-one');
            const { createRole } = await adminClient.query(createRoleWithOwnerDocument, {
                input: {
                    code: 'seller-one-asset-reader',
                    description: 'Reads Assets of Seller One',
                    permissions: [Permission.ReadAsset],
                },
            });
            expect(createRole.owner).toEqual({ kind: 'SELLER', storeId: null, sellerId: sellerOneId });
        });
    });

    // A Seller context reads only the rows of its Seller, also for a global admin. A Store header
    // names a Store in which the Seller has an APPROVED Listing, and only narrows the reads.
    describe('Seller-context reads', () => {
        let m: MarketplaceFixture;
        const rows = {
            storeCollectionId: '',
            storePromotionId: '',
            sellerPromotionId: '',
            storeOrderId: '',
            sellerOrderId: '',
            outletSellerOrderId: '',
            otherSellerOrderId: '',
            storeProductId: '',
            sellerProductId: '',
            outletListingId: '',
        };

        type Actor = 'seller admin' | 'global admin';
        const actors: Actor[] = ['seller admin', 'global admin'];

        async function actAs(actor: Actor, storeId?: string) {
            if (actor === 'seller admin') {
                await loginAs('acme-admin');
            } else {
                await adminClient.asSuperAdmin();
                adminClient.setChannelToken(null);
                adminClient.setSellerHeader(m.acme.id);
            }
            adminClient.setStoreHeader(storeId);
        }

        /** Makes a draft Order of the Store a seller Order of the Seller, as the order split does. */
        async function makeSellerOrder(orderId: string, sellerId: string, storeId: string) {
            const decode = (id: string) => Number(id.replace('T_', ''));
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order)
                .update({ id: decode(orderId) }, { sellerId: decode(sellerId), storeId: decode(storeId) });
        }

        async function createDraftOrderIn(storeId: string): Promise<string> {
            adminClient.setStoreHeader(storeId);
            const { createDraftOrder } = await adminClient.query(createDraftOrderForReadsDocument);
            adminClient.setStoreHeader(undefined);
            return createDraftOrder.id;
        }

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            m = await setUpMarketplace(adminClient);
            adminClient.setChannelToken(null);

            // Store rows of MegaMart
            adminClient.setStoreHeader(m.megaMart.id);
            rows.storeCollectionId = (
                await adminClient.query(createCollectionDocument, {
                    input: {
                        translations: [
                            { languageCode: LanguageCode.en, name: 'Mega', slug: 'mega', description: '' },
                        ],
                        filters: [],
                    },
                })
            ).createCollection.id;
            rows.storePromotionId = (
                await adminClient.query(createPromotionForReadsDocument, { input: promotionInput('Mega') })
            ).createPromotion.id;
            rows.storeProductId = (
                await adminClient.query(createProductForReadsDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Mega toaster',
                                slug: 'mega-toaster',
                                description: '',
                            },
                        ],
                    },
                })
            ).createProduct.id;
            adminClient.setStoreHeader(undefined);

            // Rows of the Seller Acme, created in a global context
            adminClient.setChannelToken(null);
            const acmeOwner = { kind: OwnerKind.SELLER, sellerId: m.acme.id };
            rows.sellerPromotionId = (
                await adminClient.query(createPromotionForReadsDocument, {
                    input: { ...promotionInput('Acme'), owner: acmeOwner },
                })
            ).createPromotion.id;
            rows.sellerProductId = (
                await adminClient.query(createProductForReadsDocument, {
                    input: {
                        owner: acmeOwner,
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Acme grill',
                                slug: 'acme-grill',
                                description: '',
                            },
                        ],
                    },
                })
            ).createProduct.id;

            // A PENDING Listing of Acme in Outlet, so Acme does not sell there
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: m.kettle.variantId, storeId: m.outlet.id, sellerId: m.acme.id },
            });
            rows.outletListingId = createListing.id;
            adminClient.setChannelToken(null);

            // Orders: the Store's own, seller Orders of Acme in MegaMart and Outlet, and one of Bolt
            rows.storeOrderId = await createDraftOrderIn(m.megaMart.id);
            rows.sellerOrderId = await createDraftOrderIn(m.megaMart.id);
            rows.outletSellerOrderId = await createDraftOrderIn(m.outlet.id);
            rows.otherSellerOrderId = await createDraftOrderIn(m.megaMart.id);
            await makeSellerOrder(rows.sellerOrderId, m.acme.id, m.megaMart.id);
            await makeSellerOrder(rows.outletSellerOrderId, m.acme.id, m.outlet.id);
            await makeSellerOrder(rows.otherSellerOrderId, m.bolt.id, m.megaMart.id);

            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'acme-team',
                    description: 'The team of Acme',
                    permissions: [
                        Permission.ReadCatalog,
                        Permission.ReadProduct,
                        Permission.CreateProduct,
                        Permission.UpdateProduct,
                        Permission.CreateCatalog,
                        Permission.UpdateCatalog,
                        Permission.ReadPromotion,
                        Permission.UpdatePromotion,
                        Permission.ReadOrder,
                    ],
                },
            });
            await createAdmin('acme-admin', [{ roleId: createRole.id, scope: sellerScope(m.acme.id) }]);
        }, TEST_SETUP_TIMEOUT_MS);

        async function readIds() {
            const { products, promotions, orders, listings } = await adminClient.query(sellerReadsDocument);
            const ids = (list: { items: Array<{ id: string }> }) => list.items.map(i => i.id).sort();
            return {
                products: ids(products),
                promotions: ids(promotions),
                orders: ids(orders),
                listings: ids(listings),
            };
        }

        for (const actor of actors) {
            describe(`as a ${actor}`, () => {
                it('lists only the rows of the Seller, without a Store header', async () => {
                    await actAs(actor);
                    expect(await readIds()).toEqual({
                        products: [rows.sellerProductId],
                        promotions: [rows.sellerPromotionId],
                        orders: [rows.sellerOrderId, rows.outletSellerOrderId].sort(),
                        listings: [m.acme.kettleListingId, rows.outletListingId].sort(),
                    });
                });

                it('narrows the Seller rows to a Store with an approved Listing', async () => {
                    await actAs(actor, m.megaMart.id);
                    expect(await probe()).toMatchObject({ storeId: m.megaMart.id, sellerId: m.acme.id });
                    expect(await readIds()).toEqual({
                        products: [rows.sellerProductId],
                        promotions: [rows.sellerPromotionId],
                        orders: [rows.sellerOrderId],
                        listings: [m.acme.kettleListingId],
                    });
                });

                it('refuses a Store with only a PENDING Listing, and one with none', async () => {
                    await actAs(actor, m.outlet.id);
                    await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
                    adminClient.setStoreHeader(storeA.storeId);
                    await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
                });

                for (const storeHeader of [false, true]) {
                    const label = storeHeader ? 'with the Store header' : 'without a Store header';

                    it(`reads no Store or other Seller row by id, ${label}`, async () => {
                        await actAs(actor, storeHeader ? m.megaMart.id : undefined);
                        const result = await adminClient.query(sellerReadByIdDocument, {
                            storeProductId: rows.storeProductId,
                            kettleId: m.kettle.productId,
                            sellerProductId: rows.sellerProductId,
                            storePromotionId: rows.storePromotionId,
                            sellerPromotionId: rows.sellerPromotionId,
                            storeOrderId: rows.storeOrderId,
                            otherSellerOrderId: rows.otherSellerOrderId,
                            sellerOrderId: rows.sellerOrderId,
                            otherListingId: m.bolt.kettleListingId,
                            ownListingId: m.acme.kettleListingId,
                        });
                        expect(result).toEqual({
                            storeProduct: null,
                            kettle: null,
                            sellerProduct: { id: rows.sellerProductId },
                            storePromotion: null,
                            sellerPromotion: { id: rows.sellerPromotionId },
                            storeOrder: null,
                            otherSellerOrder: null,
                            sellerOrder: { id: rows.sellerOrderId },
                            otherListing: null,
                            ownListing: { id: m.acme.kettleListingId },
                        });
                    });

                    it(`refuses to update a Store row, ${label}`, async () => {
                        await actAs(actor, storeHeader ? m.megaMart.id : undefined);
                        await expect(
                            adminClient.query(updateProductForReadsDocument, {
                                input: { id: rows.storeProductId, enabled: false },
                            }),
                        ).rejects.toThrow(NOT_AUTHORIZED);
                        await expect(
                            adminClient.query(updatePromotionForReadsDocument, {
                                input: { id: rows.storePromotionId, enabled: false },
                            }),
                        ).rejects.toThrow(NOT_AUTHORIZED);
                        // Its own Product it may update
                        const { updateProduct } = await adminClient.query(updateProductForReadsDocument, {
                            input: { id: rows.sellerProductId, enabled: true },
                        });
                        expect(updateProduct.id).toBe(rows.sellerProductId);
                    });

                    it(`cannot read a Store Collection, ${label}`, async () => {
                        await actAs(actor, storeHeader ? m.megaMart.id : undefined);
                        // ReadCollection does not apply to a Seller, also through a global assignment
                        await expect(
                            adminClient.query(collectionForReadsDocument, { id: rows.storeCollectionId }),
                        ).rejects.toThrow(NOT_AUTHORIZED);
                    });
                }
            });
        }

        // After the tests above, whose lists hold the Seller's Products of the set-up only
        for (const actor of actors) {
            it(`as a ${actor}, creates a Product with a variant, then reads and updates the variant, without a Store header`, async () => {
                await actAs(actor);
                const name = actor === 'seller admin' ? 'seller-admin' : 'global-admin';
                const { createProduct } = await adminClient.query(createProductForReadsDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: `Acme pan ${name}`,
                                slug: `acme-pan-${name}`,
                                description: '',
                            },
                        ],
                    },
                });
                const { createProductVariants } = await adminClient.query(createVariantsForReadsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: `ACME-PAN-${name}`,
                            prices: [{ currencyCode: CurrencyCode.EUR, price: 1500 }],
                            optionIds: [],
                            translations: [{ languageCode: LanguageCode.en, name: `Acme pan ${name}` }],
                        },
                    ],
                });
                const variantId = createProductVariants[0].id;

                // The variant of the Seller's own Product is the Seller's
                const read = await adminClient.query(variantForReadsDocument, {
                    id: variantId,
                    productId: createProduct.id,
                });
                expect(read.productVariant).toEqual({
                    id: variantId,
                    sku: `ACME-PAN-${name}`,
                    prices: [{ currencyCode: CurrencyCode.EUR, price: 1500 }],
                    options: [],
                });
                expect(read.productVariants.items).toEqual([{ id: variantId }]);
                expect(read.product.variants).toEqual([{ id: variantId }]);

                const { updateProductVariants } = await adminClient.query(updateVariantsForReadsDocument, {
                    input: [{ id: variantId, sku: `ACME-PAN-${name}-2` }],
                });
                expect(updateProductVariants).toEqual([{ id: variantId, sku: `ACME-PAN-${name}-2` }]);
            });
        }

        // A ProductOption is owned through its group, so the read and the update follow the group
        for (const actor of actors) {
            it(`as a ${actor}, creates a variant with an option group, then reads and updates its option`, async () => {
                await actAs(actor);
                const name = actor === 'seller admin' ? 'seller-admin' : 'global-admin';
                const { createProductOptionGroup } = await adminClient.query(
                    createOptionGroupForReadsDocument,
                    {
                        input: {
                            code: `acme-size-${name}`,
                            translations: [{ languageCode: LanguageCode.en, name: `Size ${name}` }],
                            options: [
                                {
                                    code: `acme-large-${name}`,
                                    translations: [{ languageCode: LanguageCode.en, name: 'Large' }],
                                },
                            ],
                        },
                    },
                );
                const optionId = createProductOptionGroup.options[0].id;
                const { createProduct } = await adminClient.query(createProductForReadsDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: `Acme sized ${name}`,
                                slug: `acme-sized-${name}`,
                                description: '',
                            },
                        ],
                    },
                });
                await adminClient.query(addOptionGroupForReadsDocument, {
                    productId: createProduct.id,
                    optionGroupId: createProductOptionGroup.id,
                });
                const { createProductVariants } = await adminClient.query(createVariantsForReadsDocument, {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: `ACME-SIZED-${name}`,
                            prices: [{ currencyCode: CurrencyCode.EUR, price: 900 }],
                            optionIds: [optionId],
                            translations: [{ languageCode: LanguageCode.en, name: `Acme sized ${name}` }],
                        },
                    ],
                });

                const read = await adminClient.query(optionForReadsDocument, {
                    variantId: createProductVariants[0].id,
                });
                expect(read.productVariant.options).toEqual([
                    {
                        id: optionId,
                        code: `acme-large-${name}`,
                        group: { id: createProductOptionGroup.id, code: `acme-size-${name}` },
                    },
                ]);

                const { updateProductOption } = await adminClient.query(updateOptionForReadsDocument, {
                    input: { id: optionId, code: `acme-xl-${name}` },
                });
                expect(updateProductOption).toEqual({ id: optionId, code: `acme-xl-${name}` });
            });
        }

        // A Seller reads the platform's global Facets and uses their values on its own Products. It
        // reads no Store's Facets or values, and edits no Facet
        describe('Facets', () => {
            const facets = { globalId: '', storeId: '', globalValueId: '', storeValueId: '' };

            beforeAll(async () => {
                await adminClient.asSuperAdmin();
                // A global Facet is created in a global context
                adminClient.setChannelToken(null);
                adminClient.setSellerHeader(undefined);
                adminClient.setStoreHeader(undefined);
                const { createFacet: globalFacet } = await adminClient.query(createFacetDocument, {
                    input: {
                        code: 'material',
                        isPrivate: false,
                        translations: [{ languageCode: LanguageCode.en, name: 'Material' }],
                        values: [
                            {
                                code: 'steel',
                                translations: [{ languageCode: LanguageCode.en, name: 'Steel' }],
                            },
                        ],
                    },
                });
                facets.globalId = globalFacet.id;
                facets.globalValueId = globalFacet.values[0].id;
                adminClient.setChannelToken(null);
                adminClient.setStoreHeader(m.megaMart.id);
                const { createFacet: storeFacet } = await adminClient.query(createFacetDocument, {
                    input: {
                        code: 'mega-range',
                        isPrivate: false,
                        translations: [{ languageCode: LanguageCode.en, name: 'Mega range' }],
                    },
                });
                facets.storeId = storeFacet.id;
                // A value of MegaMart on the global Facet
                const { createFacetValue } = await adminClient.query(createFacetValueDocument, {
                    input: {
                        facetId: facets.globalId,
                        code: 'mega-steel',
                        translations: [{ languageCode: LanguageCode.en, name: 'Mega steel' }],
                    },
                });
                facets.storeValueId = createFacetValue.id;
                adminClient.setStoreHeader(undefined);
            });

            for (const actor of actors) {
                for (const storeHeader of [false, true]) {
                    const label = storeHeader ? 'with the Store header' : 'without a Store header';

                    it(`as a ${actor}, reads the global Facets and values only, ${label}`, async () => {
                        await actAs(actor, storeHeader ? m.megaMart.id : undefined);
                        const result = await adminClient.query(sellerFacetReadsDocument, {
                            codes: ['material', 'mega-range'],
                            globalFacetId: facets.globalId,
                            globalFacetIdFilter: facets.globalId,
                            storeFacetId: facets.storeId,
                        });
                        expect(result).toEqual({
                            facets: { items: [{ code: 'material' }] },
                            globalFacet: { values: [{ code: 'steel' }] },
                            storeFacet: null,
                            facetValues: { items: [{ code: 'steel' }] },
                        });
                    });
                }

                it(`as a ${actor}, assigns a global FacetValue to its own Product and variant`, async () => {
                    await actAs(actor);
                    const name = actor === 'seller admin' ? 'seller-admin' : 'global-admin';
                    // A Store's value is not read, so it is not assigned
                    const facetValueIds = [facets.globalValueId, facets.storeValueId];
                    const { createProduct } = await adminClient.query(createProductWithFacetValuesDocument, {
                        input: {
                            facetValueIds,
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: `Acme pot ${name}`,
                                    slug: `acme-pot-${name}`,
                                    description: '',
                                },
                            ],
                        },
                    });
                    expect(createProduct.facetValues).toEqual([{ code: 'steel' }]);
                    const { createProductVariants } = await adminClient.query(
                        createVariantsWithFacetValuesDocument,
                        {
                            input: [
                                {
                                    productId: createProduct.id,
                                    sku: `ACME-POT-${name}`,
                                    facetValueIds,
                                    prices: [{ currencyCode: CurrencyCode.EUR, price: 2000 }],
                                    optionIds: [],
                                    translations: [
                                        { languageCode: LanguageCode.en, name: `Acme pot ${name}` },
                                    ],
                                },
                            ],
                        },
                    );
                    expect(createProductVariants[0].facetValues).toEqual([{ code: 'steel' }]);

                    // An update replaces the values, and removes a global one
                    const { updateProduct: cleared } = await adminClient.query(
                        updateProductFacetValuesDocument,
                        {
                            input: { id: createProduct.id, facetValueIds: [] },
                        },
                    );
                    expect(cleared.facetValues).toEqual([]);
                    const { updateProduct } = await adminClient.query(updateProductFacetValuesDocument, {
                        input: { id: rows.sellerProductId, facetValueIds },
                    });
                    expect(updateProduct.facetValues).toEqual([{ code: 'steel' }]);
                });

                it(`as a ${actor}, cannot create, update or delete a Facet or FacetValue`, async () => {
                    await actAs(actor);
                    // UpdateFacet and DeleteFacet do not apply to a Seller, also through a global
                    // assignment, and the service refuses an edit of a global Facet too
                    await expect(
                        adminClient.query(updateFacetForSellerDocument, {
                            input: { id: facets.globalId, code: 'material-2' },
                        }),
                    ).rejects.toThrow(NOT_AUTHORIZED);
                    await expect(
                        adminClient.query(deleteFacetForSellerDocument, { id: facets.globalId }),
                    ).rejects.toThrow(NOT_AUTHORIZED);
                    await expect(
                        adminClient.query(updateFacetValuesForSellerDocument, {
                            input: [{ id: facets.globalValueId, code: 'steel-2' }],
                        }),
                    ).rejects.toThrow(NOT_AUTHORIZED);
                    await expect(
                        adminClient.query(createFacetValueDocument, {
                            input: { facetId: facets.globalId, code: 'acme-steel', translations: [] },
                        }),
                    ).rejects.toThrow(NOT_AUTHORIZED);
                });
            }
        });

        it('a global admin outside a Seller context still reads every row', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            const { orders, listings } = await adminClient.query(sellerReadsDocument);
            const orderIds = orders.items.map((o: { id: string }) => o.id);
            expect(orderIds).toEqual(expect.arrayContaining([rows.storeOrderId, rows.otherSellerOrderId]));
            const listingIds = listings.items.map((l: { id: string }) => l.id);
            expect(listingIds).toEqual(expect.arrayContaining([m.bolt.kettleListingId]));
        });
    });
});
