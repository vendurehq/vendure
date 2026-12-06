import { Query, Resolver } from '@nestjs/graphql';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';
import { Allow, Ctx, PluginCommonModule, RequestContext, VendurePlugin } from '@vendure/core';
import { CreatedStore, createMarket, createStore, createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    createAdministratorDocument,
    createCollectionDocument,
    createFacetDocument,
    createFacetValueDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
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
        adminClient.setHeader(DEFAULT_CHANNEL_TOKEN_KEY, null);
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

        it('gives a global admin the Store which the header names', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            adminClient.setStoreHeader(storeB.storeId);
            expect(await probe()).toMatchObject({
                storeId: storeB.storeId,
                isGlobal: false,
                isSellerContext: false,
            });
        });

        it('still accepts the deprecated Channel token header, as the Store of that Channel', async () => {
            await loginAs('store-admin-a');
            adminClient.setHeader(DEFAULT_CHANNEL_TOKEN_KEY, storeA.token);
            expect(await probe()).toMatchObject({ storeId: storeA.storeId, canReadAsset: true });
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

        it('fails for a Store which a Seller admin does not cover', async () => {
            await loginAs('seller-admin-one');
            adminClient.setStoreHeader(storeA.storeId);
            await expect(probe()).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('gives a global admin the Seller and the Store which the headers name', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(null);
            adminClient.setSellerHeader(sellerTwoId);
            adminClient.setStoreHeader(storeA.storeId);
            expect(await probe()).toMatchObject({
                sellerId: sellerTwoId,
                storeId: storeA.storeId,
                isSellerContext: true,
                isGlobal: false,
            });
        });

        it('refuses a Seller owner for a Collection or a FacetValue, which a Seller cannot own', async () => {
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
            adminClient.setSellerHeader(sellerOneId);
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
            ).rejects.toThrow('An entity cannot be created with a Seller owner');
            await expect(
                adminClient.query(createFacetValueDocument, {
                    input: {
                        facetId: createFacet.id,
                        code: 'seller-value',
                        translations: [{ languageCode: LanguageCode.en, name: 'Seller value' }],
                    },
                }),
            ).rejects.toThrow('An entity cannot be created with a Seller owner');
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
});
