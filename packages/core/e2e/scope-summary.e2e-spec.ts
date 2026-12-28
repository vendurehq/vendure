import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, OwnerKind, Permission } from '@vendure/common/lib/generated-types';
import { createMarket, createSalesChannel, createStore, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { graphql, ResultOf } from './graphql/graphql-admin';
import { createAdminWithRole } from './utils/admin-with-role';
import { expectRejects } from './utils/expect-rejects';
import {
    createListingDocument,
    createPriceListDocument,
    createSellerDocument,
    setListingStatusDocument,
} from './utils/marketplace-fixture';
import { globalScope, sellerScope, storeScope, TestScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';

const scopeSummaryDocument = graphql(`
    query ScopeSummary {
        scopeSummary {
            storeCount
            marketCount
            currencyCount
            salesChannelCount
            sellerCount
            priceListCount
        }
    }
`);

const visibleRowsDocument = graphql(`
    query ScopeSummaryVisibleRows {
        stores {
            totalItems
            items {
                markets {
                    items {
                        currencyCode
                    }
                }
                salesChannels {
                    totalItems
                }
            }
        }
        sellers {
            totalItems
        }
        priceLists {
            items {
                code
                isBase
                owner {
                    kind
                }
            }
        }
    }
`);

type Summary = ResultOf<typeof scopeSummaryDocument>['scopeSummary'];

const nothing: Summary = {
    storeCount: 0,
    marketCount: 0,
    currencyCount: 0,
    salesChannelCount: 0,
    sellerCount: 0,
    priceListCount: 0,
};

const readPermissions = [
    Permission.ReadSettings,
    Permission.ReadSeller,
    Permission.ReadCatalog,
    Permission.ReadPriceList,
];

describe('scopeSummary', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    beforeAll(async () => {
        await server.init({
            initialData: { ...initialData, collections: [] },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    afterEach(() => asSuperAdmin());

    /** Logs in as the global administrator, in a global context. */
    async function asSuperAdmin() {
        clearScope();
        await adminClient.asSuperAdmin();
        clearScope();
    }

    function clearScope() {
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(null);
        adminClient.setStoreHeader(undefined);
    }

    let adminCount = 0;

    /**
     * Logs in as a new administrator who holds the permissions in the scopes. The client selects the
     * Store of an administrator who has only one.
     */
    async function asAdminWith(permissions: Permission[], scopes: TestScope[]) {
        const credentials = { emailAddress: `summary-${++adminCount}@test.com`, password: 'test-password' };
        await createAdminWithRole(adminClient, credentials, permissions, scopes);
        await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
    }

    async function getSummary() {
        return (await adminClient.query(scopeSummaryDocument)).scopeSummary;
    }

    it('counts one of each for a global administrator of an install with one Store', async () => {
        const { sellers } = await adminClient.query(visibleRowsDocument);
        expect(await getSummary()).toEqual({
            storeCount: 1,
            marketCount: 1,
            currencyCount: 1,
            salesChannelCount: 1,
            sellerCount: sellers.totalItems,
            // The base list and the global default list are not counted
            priceListCount: 0,
        });
    });

    describe('with several Stores and Sellers', () => {
        let euStoreId: string;
        let ukStoreId: string;
        let acmeId: string;
        let everything: Summary;

        beforeAll(async () => {
            euStoreId = (await createStore(adminClient, { code: 'eu', currencyCode: CurrencyCode.EUR }))
                .storeId;
            await createMarket(adminClient, {
                storeId: euStoreId,
                code: 'at',
                currencyCode: CurrencyCode.EUR,
            });
            await createMarket(adminClient, {
                storeId: euStoreId,
                code: 'ch',
                currencyCode: CurrencyCode.CHF,
            });
            await createSalesChannel(adminClient, { storeId: euStoreId, code: 'eu-app' });
            ukStoreId = (await createStore(adminClient, { code: 'uk', currencyCode: CurrencyCode.GBP }))
                .storeId;

            acmeId = await createSeller('Acme');
            await createSeller('Bolt');
            // Acme sells in the Store "uk"
            await listProductsInStores(adminClient, ['T_1'], [ukStoreId]);
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: 'T_1', storeId: ukStoreId, sellerId: acmeId },
            });
            await adminClient.query(setListingStatusDocument, { id: createListing.id, status: 'LISTED' });

            await createPriceList('global-sale', { kind: OwnerKind.GLOBAL });
            await createPriceList('eu-sale', { kind: OwnerKind.STORE, storeId: euStoreId });
            // The prefix of the global default lists is free for the lists of a Store
            await createPriceList('default-eu', { kind: OwnerKind.STORE, storeId: euStoreId });
            await createPriceList('acme-base', { kind: OwnerKind.SELLER, sellerId: acmeId }, true);
            await createPriceList('acme-sale', { kind: OwnerKind.SELLER, sellerId: acmeId });

            everything = {
                storeCount: 3,
                marketCount: 5,
                currencyCount: 4,
                salesChannelCount: 4,
                sellerCount: (await adminClient.query(visibleRowsDocument)).sellers.totalItems,
                priceListCount: 4,
            };
        }, TEST_SETUP_TIMEOUT_MS);

        async function createSeller(name: string) {
            return (await adminClient.query(createSellerDocument, { input: { name } })).createSeller.id;
        }

        function createPriceList(
            code: string,
            owner: { kind: OwnerKind; storeId?: string; sellerId?: string },
            isBase = false,
        ) {
            return adminClient.query(createPriceListDocument, {
                input: {
                    owner,
                    name: code,
                    code,
                    currencyCode: CurrencyCode.EUR,
                    pricesIncludeTax: true,
                    isBase,
                },
            });
        }

        it('counts everything for a global administrator in a global context', async () => {
            expect(await getSummary()).toEqual(everything);
            const { stores, sellers, priceLists } = await adminClient.query(visibleRowsDocument);
            // The prefix is reserved in global lists only, so a Store's list with it is counted
            const isGlobalDefault = (list: (typeof priceLists.items)[number]) =>
                list.owner?.kind === OwnerKind.GLOBAL && list.code.startsWith('default-');
            const markets = stores.items.flatMap(store => store.markets.items);
            expect(everything).toEqual({
                storeCount: stores.totalItems,
                marketCount: markets.length,
                currencyCount: new Set(markets.map(market => market.currencyCode)).size,
                salesChannelCount: stores.items.reduce((sum, s) => sum + s.salesChannels.totalItems, 0),
                sellerCount: sellers.totalItems,
                priceListCount: priceLists.items.filter(list => !list.isBase && !isGlobalDefault(list))
                    .length,
            });
        });

        it('counts the rows of the Store in a Store context, and every Store and Seller', async () => {
            adminClient.setStoreHeader(euStoreId);
            expect(await getSummary()).toEqual({
                ...everything,
                marketCount: 3,
                currencyCount: 2,
                salesChannelCount: 2,
                // Its own two lists, and the global one
                priceListCount: 3,
            });
        });

        it('counts only its Store for a Store administrator', async () => {
            await asAdminWith(readPermissions, [storeScope(ukStoreId)]);
            expect(await getSummary()).toEqual({
                storeCount: 1,
                marketCount: 1,
                currencyCount: 1,
                salesChannelCount: 1,
                // Acme sells in the Store, but the administrator can't list Sellers
                sellerCount: 0,
                priceListCount: 1,
            });
        });

        it('counts nothing which needs a permission for an administrator who is only logged in', async () => {
            await asAdminWith([], [storeScope(euStoreId)]);
            // The Markets of a Store need no permission beyond covering the Store
            expect(await getSummary()).toEqual({
                ...nothing,
                storeCount: 1,
                marketCount: 3,
                currencyCount: 2,
            });
            await asSuperAdmin();
            await asAdminWith([], [globalScope]);
            expect(await getSummary()).toEqual({
                ...nothing,
                storeCount: 3,
                marketCount: 5,
                currencyCount: 4,
            });
        });

        it('checks each permission on its own', async () => {
            await asAdminWith([Permission.ReadSalesChannel], [storeScope(euStoreId)]);
            expect(await getSummary()).toMatchObject({
                salesChannelCount: 2,
                sellerCount: 0,
                priceListCount: 0,
            });
            await asSuperAdmin();
            await asAdminWith([Permission.ReadPriceList], [storeScope(euStoreId)]);
            expect(await getSummary()).toMatchObject({
                salesChannelCount: 0,
                sellerCount: 0,
                priceListCount: 3,
            });
            await asSuperAdmin();
            await asAdminWith([Permission.ReadSeller], [globalScope]);
            expect(await getSummary()).toMatchObject({
                salesChannelCount: 0,
                sellerCount: everything.sellerCount,
                priceListCount: 0,
            });
        });

        it('counts the Stores of an administrator of several Stores before one is selected', async () => {
            await asAdminWith(readPermissions, [storeScope(euStoreId), storeScope(ukStoreId)]);
            const withoutStore = {
                storeCount: 2,
                marketCount: 4,
                currencyCount: 3,
                salesChannelCount: 3,
                sellerCount: 0,
                // The lists are read in one Store
                priceListCount: 0,
            };
            expect(await getSummary()).toEqual(withoutStore);
            adminClient.setStoreHeader(ukStoreId);
            expect(await getSummary()).toEqual({
                ...withoutStore,
                marketCount: 1,
                currencyCount: 1,
                salesChannelCount: 1,
                priceListCount: 1,
            });
        });

        it('counts only its own rows for a Seller', async () => {
            const ofAcme = {
                storeCount: 0,
                // Those of the Store "uk", in which it sells
                marketCount: 1,
                currencyCount: 1,
                salesChannelCount: 0,
                sellerCount: 1,
                priceListCount: 1,
            };
            await asAdminWith(readPermissions, [sellerScope(acmeId)]);
            expect(await getSummary()).toEqual(ofAcme);
            await asSuperAdmin();
            await asAdminWith([], [sellerScope(acmeId)]);
            expect(await getSummary()).toEqual(nothing);
            // A global administrator who acts for the Seller still covers every Store and Seller
            await asSuperAdmin();
            adminClient.setSellerHeader(acmeId);
            expect(await getSummary()).toEqual({
                ...ofAcme,
                storeCount: 3,
                sellerCount: everything.sellerCount,
            });
        });

        it('needs a login', async () => {
            await adminClient.asAnonymousUser();
            await expectRejects(getSummary, 'You are not currently authorized to perform this action');
        });
    });
});
