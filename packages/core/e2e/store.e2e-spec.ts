import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_SALES_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';
import { EventBus, mergeConfig, StoreEvent } from '@vendure/core';
import {
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createRoleDocument,
    getZonesDocument,
} from './graphql/shared-definitions';
import { MarketplaceFixture, setUpMarketplace } from './utils/marketplace-fixture';
import { sellerScope, storeScope } from './utils/role-scope';

const NOT_AUTHORIZED = 'You are not currently authorized to perform this action';
const PASSWORD = 'test-password';

const storeFragment = graphql(`
    fragment StoreFields on Store {
        id
        code
        defaultLanguageCode
        globalCatalog
        trackInventory
        outOfStockThreshold
        pool {
            id
            code
        }
        defaultMarket {
            id
            code
            currencyCode
        }
        defaultSalesChannel {
            id
            token
        }
    }
`);

const storesDocument = graphql(
    `
        query Stores($poolId: ID, $options: StoreListOptions) {
            stores(poolId: $poolId, options: $options) {
                items {
                    ...StoreFields
                }
                totalItems
            }
        }
    `,
    [storeFragment],
);

const storeDocument = graphql(
    `
        query Store($id: ID!) {
            store(id: $id) {
                ...StoreFields
                markets {
                    items {
                        code
                    }
                    totalItems
                }
            }
        }
    `,
    [storeFragment],
);

const storeSalesChannelsDocument = graphql(`
    query StoreSalesChannels($id: ID!) {
        store(id: $id) {
            id
            salesChannels {
                items {
                    token
                }
                totalItems
            }
        }
    }
`);

const storeListsByIdDocument = graphql(`
    query StoreListsById(
        $id: ID!
        $marketOptions: MarketListOptions
        $salesChannelOptions: SalesChannelListOptions
    ) {
        store(id: $id) {
            id
            markets(options: $marketOptions) {
                items {
                    id
                    code
                }
            }
            salesChannels(options: $salesChannelOptions) {
                items {
                    id
                    token
                }
            }
        }
    }
`);

const createStoreDocument = graphql(
    `
        mutation CreateStore($input: CreateStoreInput!) {
            createStore(input: $input) {
                ...StoreFields
            }
        }
    `,
    [storeFragment],
);

const updateStoreDocument = graphql(
    `
        mutation UpdateStore($input: UpdateStoreInput!) {
            updateStore(input: $input) {
                ...StoreFields
            }
        }
    `,
    [storeFragment],
);

const deleteStoreDocument = graphql(`
    mutation DeleteStore($id: ID!) {
        deleteStore(id: $id) {
            result
            message
        }
    }
`);

const activeScopeDocument = graphql(`
    query ActiveScope {
        activeScope {
            isGlobal
            store {
                id
                code
            }
            market {
                code
            }
            seller {
                id
                name
            }
        }
    }
`);

const activeScopeSalesChannelDocument = graphql(`
    query ActiveScopeSalesChannel {
        activeScope {
            salesChannel {
                id
                token
            }
        }
    }
`);

const createSellerDocument = graphql(`
    mutation CreateSellerForStores($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const createCustomerPoolDocument = graphql(`
    mutation CreatePoolForStores($input: CreateCustomerPoolInput!) {
        createCustomerPool(input: $input) {
            id
            code
        }
    }
`);

const shopActiveEnvironmentDocument = shopGraphql(`
    query ShopActiveEnvironment {
        activeScope {
            store {
                id
                code
                defaultLanguageCode
                trackInventory
                outOfStockThreshold
                defaultMarket {
                    id
                    code
                    currencyCode
                }
            }
            market {
                id
                storeId
                store {
                    code
                }
                code
                isDefault
                currencyCode
                defaultLanguageCode
                availableLanguageCodes
                pricesIncludeTax
                defaultTaxZone {
                    id
                    name
                }
                defaultShippingZone {
                    id
                    name
                }
                countries {
                    id
                    code
                    name
                    translations {
                        languageCode
                        name
                    }
                }
            }
            salesChannel {
                id
                storeId
                store {
                    code
                }
                code
                token
                isDefault
                defaultMarket {
                    id
                    code
                }
                allowedMarkets {
                    id
                    code
                }
            }
        }
    }
`);

describe('Store Admin API', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                Store: [
                    { name: 'publicTag', type: 'string', public: true },
                    { name: 'internalNote', type: 'string', public: false },
                ],
            },
            settingsStoreFields: {
                storeTest: [{ name: 'globalBanner' }],
            },
        }),
    );

    let zoneId: string;
    let storeA: { storeId: string; token: string };
    let storeB: { storeId: string; token: string };
    let sellerId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { zones } = await adminClient.query(getZonesDocument);
        zoneId = zones.items[0].id;

        storeA = await createStore(adminClient, { code: 'store-a' });
        storeB = await createStore(adminClient, { code: 'store-b', currencyCode: CurrencyCode.EUR });
        adminClient.setSalesChannelToken(null);
        await createMarket(adminClient, {
            storeId: storeB.storeId,
            code: 'ch',
            currencyCode: CurrencyCode.CHF,
        });
        sellerId = (await adminClient.query(createSellerDocument, { input: { name: 'Seller One' } }))
            .createSeller.id;

        const { createRole: readerRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-reader',
                description: 'Reads products and settings',
                permissions: [Permission.ReadProduct, Permission.ReadSettings, Permission.UpdateStore],
            },
        });
        const { createRole: creatorRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-creator',
                description: 'Holds CreateStore, which grants nothing in a Store',
                permissions: [Permission.CreateStore, Permission.ReadProduct],
            },
        });
        const { createRole: deleterRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-deleter',
                description: 'Holds DeleteStore, which applies only globally',
                permissions: [Permission.DeleteStore, Permission.ReadProduct],
            },
        });
        const { createRole: salesChannelReaderRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'sales-channel-reader',
                description: 'Reads SalesChannels',
                permissions: [Permission.ReadSalesChannel, Permission.ReadProduct],
            },
        });
        const { createRole: productReaderRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'product-reader',
                description: 'Reads products only',
                permissions: [Permission.ReadProduct],
            },
        });
        await createAdmin('store-admin-a', [{ roleId: readerRole.id, scope: storeScope(storeA.storeId) }]);
        await createAdmin('store-deleter-a', [{ roleId: deleterRole.id, scope: storeScope(storeA.storeId) }]);
        await createAdmin('split-admin', [
            { roleId: salesChannelReaderRole.id, scope: storeScope(storeA.storeId) },
            { roleId: productReaderRole.id, scope: storeScope(storeB.storeId) },
        ]);
        await createAdmin('store-creator-a', [{ roleId: creatorRole.id, scope: storeScope(storeA.storeId) }]);
        await createAdmin('seller-admin', [{ roleId: readerRole.id, scope: sellerScope(sellerId) }]);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    afterEach(async () => {
        adminClient.setStoreHeader(undefined);
        adminClient.setSellerHeader(undefined);
        adminClient.setMarketCode(null);
        adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(null);
    });

    async function createAdmin(name: string, roleAssignments: Array<{ roleId: string; scope: any }>) {
        await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: `${name}@stores.test`,
                firstName: name,
                lastName: 'Admin',
                password: PASSWORD,
                roleAssignments,
            },
        });
    }

    async function loginAs(name: string) {
        await adminClient.asUserWithCredentials(`${name}@stores.test`, PASSWORD);
        adminClient.setChannelToken(null);
    }

    describe('CRUD', () => {
        let createdId: string;

        it('creates a Store with its default Market and SalesChannel', async () => {
            const { createCustomerPool } = await adminClient.query(createCustomerPoolDocument, {
                input: { code: 'b2b' },
            });
            const { createStore: store } = await adminClient.query(createStoreDocument, {
                input: {
                    code: 'new-store',
                    token: 'new-store-token',
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultTaxZoneId: zoneId,
                    defaultShippingZoneId: zoneId,
                    poolId: createCustomerPool.id,
                    globalCatalog: 'ALL_EXCEPT',
                    trackInventory: false,
                    outOfStockThreshold: 5,
                },
            });
            createdId = store.id;
            expect(store).toMatchObject({
                code: 'new-store',
                defaultLanguageCode: LanguageCode.en,
                globalCatalog: 'ALL_EXCEPT',
                trackInventory: false,
                outOfStockThreshold: 5,
                pool: { code: 'b2b' },
                defaultMarket: { code: 'new-store', currencyCode: CurrencyCode.GBP },
                defaultSalesChannel: { token: 'new-store-token' },
            });
        });

        it('defaults to the ONLY global catalog and the default pool', async () => {
            const { createStore: store } = await adminClient.query(createStoreDocument, {
                input: {
                    code: 'plain-store',
                    token: 'plain-store-token',
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    defaultTaxZoneId: zoneId,
                    defaultShippingZoneId: zoneId,
                },
            });
            expect(store).toMatchObject({
                globalCatalog: 'ONLY',
                trackInventory: true,
                outOfStockThreshold: 0,
                pool: { code: 'default' },
            });
            const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: store.id });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);
        });

        it('rejects a default language which the install does not offer', async () => {
            await expect(
                adminClient.query(createStoreDocument, {
                    input: {
                        code: 'bad-language',
                        token: 'bad-language-token',
                        defaultLanguageCode: LanguageCode.zu,
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: false,
                        defaultTaxZoneId: zoneId,
                        defaultShippingZoneId: zoneId,
                    },
                }),
            ).rejects.toThrow('The language "zu" is not one of the available languages');
        });

        it('reads a Store with its Markets and SalesChannels', async () => {
            const { store } = await adminClient.query(storeDocument, { id: storeB.storeId });
            expect(store?.code).toBe('store-b');
            expect(store?.markets.items.map(m => m.code).sort()).toEqual(['ch', 'store-b']);
            const { store: withSalesChannels } = await adminClient.query(storeSalesChannelsDocument, {
                id: storeB.storeId,
            });
            expect(withSalesChannels?.salesChannels.items).toEqual([{ token: storeB.token }]);
        });

        it("filters a Store's Markets and SalesChannels by id", async () => {
            const { store: all } = await adminClient.query(storeListsByIdDocument, { id: storeB.storeId });
            const market = all?.markets.items.find(m => m.code === 'ch');
            const salesChannel = all?.salesChannels.items[0];
            if (!market || !salesChannel) {
                throw new Error('Store B has no "ch" Market or no SalesChannel');
            }
            const { store } = await adminClient.query(storeListsByIdDocument, {
                id: storeB.storeId,
                marketOptions: { filter: { id: { in: [market.id] }, storeId: { eq: storeB.storeId } } },
                salesChannelOptions: { filter: { id: { eq: salesChannel.id } } },
            });
            expect(store?.markets.items).toEqual([market]);
            expect(store?.salesChannels.items).toEqual([salesChannel]);
        });

        it('updates a Store with its default SalesChannel', async () => {
            const { updateStore } = await adminClient.query(updateStoreDocument, {
                input: {
                    id: createdId,
                    code: 'renamed-store',
                    token: 'renamed-store-token',
                    globalCatalog: 'ONLY',
                    trackInventory: true,
                    outOfStockThreshold: 2,
                },
            });
            expect(updateStore).toMatchObject({
                code: 'renamed-store',
                globalCatalog: 'ONLY',
                trackInventory: true,
                outOfStockThreshold: 2,
                // Renaming the Store leaves the code of its Markets alone
                defaultMarket: { code: 'new-store' },
                defaultSalesChannel: { token: 'renamed-store-token' },
            });
        });

        it('deletes a Store', async () => {
            const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: createdId });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);
            const { store } = await adminClient.query(storeDocument, { id: createdId });
            expect(store).toBeNull();
        });

        it('does not delete the first Store of the install', async () => {
            const { stores } = await adminClient.query(storesDocument, {
                options: { sort: { id: 'ASC' }, take: 1 },
            });
            const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: stores.items[0].id });
            expect(deleteStore.result).toBe(DeletionResult.NOT_DELETED);
        });
    });

    describe('stores', () => {
        it("lists only a Store admin's own Stores", async () => {
            await loginAs('store-admin-a');
            adminClient.setStoreHeader(storeA.storeId);
            const { stores } = await adminClient.query(storesDocument);
            expect(stores.items.map(s => s.id)).toEqual([storeA.storeId]);
            expect(stores.totalItems).toBe(1);
        });

        it('lists no Store for a Seller admin', async () => {
            await loginAs('seller-admin');
            adminClient.setSellerHeader(sellerId);
            const { stores } = await adminClient.query(storesDocument);
            expect(stores).toEqual({ items: [], totalItems: 0 });
        });

        it("returns no other Store's row to a Store admin", async () => {
            await loginAs('store-admin-a');
            adminClient.setStoreHeader(storeA.storeId);
            const { store } = await adminClient.query(storeDocument, { id: storeB.storeId });
            expect(store).toBeNull();
        });

        it("reads a Store's SalesChannels and defaultSalesChannel only with a SalesChannel permission in that Store", async () => {
            await loginAs('split-admin');
            adminClient.setStoreHeader(storeA.storeId);
            const { store } = await adminClient.query(storeSalesChannelsDocument, { id: storeA.storeId });
            expect(store?.salesChannels.items.map(c => c.token)).toEqual([storeA.token]);
            const { store: withDefault } = await adminClient.query(storeDocument, { id: storeA.storeId });
            expect(withDefault?.defaultSalesChannel.token).toBe(storeA.token);
            // split-admin covers store B, but holds only ReadProduct there
            await expect(
                adminClient.query(storeSalesChannelsDocument, { id: storeB.storeId }),
            ).rejects.toThrow(NOT_AUTHORIZED);
            await expect(adminClient.query(storeDocument, { id: storeB.storeId })).rejects.toThrow(
                NOT_AUTHORIZED,
            );
        });

        it('pages and filters every Store for a global admin, without expanding the assignment', async () => {
            for (let i = 0; i < 22; i++) {
                await createStore(adminClient, { code: `paged-${String(i).padStart(2, '0')}` });
            }
            // The default Store, store-a, store-b and 22 more
            const { stores: page } = await adminClient.query(storesDocument, {
                options: {
                    take: 3,
                    skip: 3,
                    sort: { code: 'ASC' },
                    filter: { code: { contains: 'paged-' } },
                },
            });
            expect(page.totalItems).toBe(22);
            expect(page.items.map(s => s.code)).toEqual(['paged-03', 'paged-04', 'paged-05']);

            const { stores: all } = await adminClient.query(storesDocument, { options: { take: 3 } });
            expect(all.totalItems).toBe(25);
            expect(all.items.length).toBe(3);
        });

        it("lists every Store while a global admin works in one Store, and reads each Store's Markets", async () => {
            adminClient.setStoreHeader(storeA.storeId);
            const { stores } = await adminClient.query(storesDocument, {
                options: { filter: { code: { eq: 'store-b' } } },
            });
            expect(stores.items.map(s => s.id)).toEqual([storeB.storeId]);
            const { store } = await adminClient.query(storeDocument, { id: storeB.storeId });
            expect(store?.markets.totalItems).toBe(2);
        });

        it('lists only the Stores of a CustomerPool, paged, within the Stores the admin covers', async () => {
            const { createCustomerPool: pool } = await adminClient.query(createCustomerPoolDocument, {
                input: { code: 'filter-pool' },
            });
            for (const code of ['pool-b', 'pool-c', 'pool-a']) {
                await createStore(adminClient, { code, poolId: pool.id });
            }
            const { stores: page } = await adminClient.query(storesDocument, {
                poolId: pool.id,
                options: { take: 2, sort: { code: 'ASC' } },
            });
            expect(page.totalItems).toBe(3);
            expect(page.items.map(s => [s.code, s.pool.id])).toEqual([
                ['pool-a', pool.id],
                ['pool-b', pool.id],
            ]);

            const { store } = await adminClient.query(storeDocument, { id: storeA.storeId });
            const defaultPoolId = store?.pool.id;
            expect(defaultPoolId).toBeDefined();
            const { stores: defaultPool } = await adminClient.query(storesDocument, {
                poolId: defaultPoolId,
                options: { take: 100 },
            });
            expect(defaultPool.items.map(s => s.id)).toContain(storeA.storeId);
            expect(defaultPool.items.every(s => s.pool.id === defaultPoolId)).toBe(true);

            // store-admin-a covers store-a only, whatever the pool
            await loginAs('store-admin-a');
            adminClient.setStoreHeader(storeA.storeId);
            const { stores: covered } = await adminClient.query(storesDocument, { poolId: defaultPoolId });
            expect(covered.items.map(s => s.id)).toEqual([storeA.storeId]);
            const { stores: otherPool } = await adminClient.query(storesDocument, { poolId: pool.id });
            expect(otherPool).toEqual({ items: [], totalItems: 0 });
        });
    });

    describe('activeScope', () => {
        it('is global, with no Store, for a global admin with no header', async () => {
            const { activeScope } = await adminClient.query(activeScopeDocument);
            expect(activeScope).toMatchObject({
                isGlobal: true,
                store: null,
                seller: null,
            });
        });

        it('is not global with a header which names the default Store', async () => {
            adminClient.setStoreHeader('T_1');
            const { activeScope } = await adminClient.query(activeScopeDocument);
            expect(activeScope).toMatchObject({ isGlobal: false, store: { id: 'T_1' } });
        });

        it('follows the Store and Market headers', async () => {
            adminClient.setStoreHeader(storeB.storeId);
            adminClient.setMarketCode('ch');
            const { activeScope } = await adminClient.query(activeScopeDocument);
            expect(activeScope).toMatchObject({
                isGlobal: false,
                store: { id: storeB.storeId, code: 'store-b' },
                market: { code: 'ch' },
                seller: null,
            });
            const { store } = await adminClient.query(storeDocument, { id: storeB.storeId });
            const { activeScope: withSalesChannel } = await adminClient.query(
                activeScopeSalesChannelDocument,
            );
            expect(withSalesChannel.salesChannel?.id).toBe(store?.defaultSalesChannel.id);
        });

        it("returns the SalesChannel only with a SalesChannel permission in the request's Store", async () => {
            await loginAs('split-admin');
            adminClient.setStoreHeader(storeA.storeId);
            const { activeScope } = await adminClient.query(activeScopeSalesChannelDocument);
            expect(activeScope.salesChannel?.token).toBe(storeA.token);
            // split-admin covers store B, but holds only ReadProduct there
            adminClient.setStoreHeader(storeB.storeId);
            await expect(adminClient.query(activeScopeSalesChannelDocument)).rejects.toThrow(NOT_AUTHORIZED);
            const { activeScope: withoutSalesChannel } = await adminClient.query(activeScopeDocument);
            expect(withoutSalesChannel.store?.id).toBe(storeB.storeId);
        });

        it('has the Seller of a Seller header, with no Store', async () => {
            await loginAs('seller-admin');
            adminClient.setSellerHeader(sellerId);
            const { activeScope } = await adminClient.query(activeScopeDocument);
            expect(activeScope).toMatchObject({
                isGlobal: false,
                store: null,
                market: null,
                seller: { id: sellerId, name: 'Seller One' },
            });
        });
    });

    describe('activeScope of a Seller in a Store', () => {
        let marketplace: MarketplaceFixture;

        beforeAll(async () => {
            marketplace = await setUpMarketplace(adminClient);
            adminClient.setChannelToken(null);
        });

        it('has the Seller and the Store of a Seller and a Store header', async () => {
            // acme has a LISTED Listing in MegaMart
            adminClient.setSellerHeader(marketplace.acme.id);
            adminClient.setStoreHeader(marketplace.megaMart.id);
            const { activeScope } = await adminClient.query(activeScopeDocument);
            expect(activeScope).toMatchObject({
                isGlobal: false,
                store: { id: marketplace.megaMart.id },
                seller: { id: marketplace.acme.id },
            });
            // A Seller context grants only Seller permissions, which don't read the Store's SalesChannel
            await expect(adminClient.query(activeScopeSalesChannelDocument)).rejects.toThrow(NOT_AUTHORIZED);
        });
    });

    describe('permissions', () => {
        it('a Store-scoped role cannot create a Store', async () => {
            await loginAs('store-creator-a');
            adminClient.setStoreHeader(storeA.storeId);
            await expect(
                adminClient.query(createStoreDocument, {
                    input: {
                        code: 'forbidden-store',
                        token: 'forbidden-store-token',
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: false,
                        defaultTaxZoneId: zoneId,
                        defaultShippingZoneId: zoneId,
                    },
                }),
            ).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('a Store admin updates their own Store but not another', async () => {
            await loginAs('store-admin-a');
            adminClient.setStoreHeader(storeA.storeId);
            const { updateStore } = await adminClient.query(updateStoreDocument, {
                input: { id: storeA.storeId, outOfStockThreshold: 3 },
            });
            expect(updateStore.outOfStockThreshold).toBe(3);
            await expect(
                adminClient.query(updateStoreDocument, {
                    input: { id: storeB.storeId, outOfStockThreshold: 3 },
                }),
            ).rejects.toThrow(NOT_AUTHORIZED);
            // An id with no Store gets the same answer, so it does not tell which ids exist
            await expect(
                adminClient.query(updateStoreDocument, { input: { id: '99999', outOfStockThreshold: 3 } }),
            ).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('a Store admin cannot delete their Store, even with DeleteStore', async () => {
            await loginAs('store-deleter-a');
            adminClient.setStoreHeader(storeA.storeId);
            await expect(adminClient.query(deleteStoreDocument, { id: storeA.storeId })).rejects.toThrow(
                NOT_AUTHORIZED,
            );
        });
    });

    describe('Shop API active environment', () => {
        afterEach(() => {
            shopClient.setChannelToken(null);
            shopClient.setMarketCode(null);
        });

        it('returns the active scope for the targeted Store and Market', async () => {
            shopClient.setChannelToken(storeB.token);
            const defaultEnv = await shopClient.query(shopActiveEnvironmentDocument);
            expect(defaultEnv.activeScope.store).toMatchObject({
                id: storeB.storeId,
                code: 'store-b',
                defaultLanguageCode: LanguageCode.en,
                defaultMarket: { code: 'store-b', currencyCode: CurrencyCode.EUR },
            });
            expect(defaultEnv.activeScope.market).toMatchObject({
                storeId: storeB.storeId,
                store: { code: 'store-b' },
                code: 'store-b',
                isDefault: true,
                currencyCode: CurrencyCode.EUR,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: false,
                defaultTaxZone: { id: zoneId },
                defaultShippingZone: { id: zoneId },
                countries: [],
            });
            expect(defaultEnv.activeScope.salesChannel).toMatchObject({
                storeId: storeB.storeId,
                store: { code: 'store-b' },
                code: 'store-b',
                token: storeB.token,
                isDefault: true,
                // No pinned default Market: requests without a Market header use the Store's one
                defaultMarket: null,
            });

            // Switch Market via market header
            shopClient.setMarketCode('ch');
            const chEnv = await shopClient.query(shopActiveEnvironmentDocument);
            expect(chEnv.activeScope.store.id).toBe(storeB.storeId);
            expect(chEnv.activeScope.market).toMatchObject({
                storeId: storeB.storeId,
                code: 'ch',
                isDefault: false,
                currencyCode: CurrencyCode.CHF,
            });
            expect(chEnv.activeScope.salesChannel.token).toBe(storeB.token);
        });

        it('translates activeScope.market.countries across languages without poisoning cached Country instances', async () => {
            await adminClient.query(
                gql`
                    mutation ($input: UpdateGlobalSettingsInput!) {
                        updateGlobalSettings(input: $input) {
                            ... on GlobalSettings {
                                id
                                availableLanguages
                            }
                        }
                    }
                `,
                {
                    input: {
                        availableLanguages: [LanguageCode.en, LanguageCode.de],
                    },
                },
            );
            // Find an existing country, add a German translation, and attach it to Market "ch"
            const { countries } = await adminClient.query(gql`
                query {
                    countries(options: { take: 1 }) {
                        items {
                            id
                            code
                            name
                        }
                    }
                }
            `);
            const country = countries.items[0];
            await adminClient.query(
                gql`
                    mutation ($input: UpdateCountryInput!) {
                        updateCountry(input: $input) {
                            id
                        }
                    }
                `,
                {
                    input: {
                        id: country.id,
                        translations: [
                            { languageCode: LanguageCode.en, name: 'Testland EN' },
                            { languageCode: LanguageCode.de, name: 'Testland DE' },
                        ],
                    },
                },
            );
            const { markets: storeBMarkets } = await adminClient.query(
                gql`
                    query ($storeId: ID!) {
                        markets(storeId: $storeId) {
                            items {
                                id
                                code
                            }
                        }
                    }
                `,
                { storeId: storeB.storeId },
            );
            const chMarket = storeBMarkets.items.find((m: { id: string; code: string }) => m.code === 'ch')!;
            await adminClient.query(
                gql`
                    mutation ($input: UpdateMarketInput!) {
                        updateMarket(input: $input) {
                            id
                        }
                    }
                `,
                {
                    input: {
                        id: chMarket.id,
                        availableLanguageCodes: [LanguageCode.en, LanguageCode.de],
                        countryIds: [country.id],
                    },
                },
            );

            shopClient.setChannelToken(storeB.token);
            shopClient.setMarketCode('ch');

            const enRes = await shopClient.query(
                shopActiveEnvironmentDocument,
                {},
                { languageCode: LanguageCode.en },
            );
            expect(enRes.activeScope.market.countries).toHaveLength(1);
            expect(enRes.activeScope.market.countries[0].name).toBe('Testland EN');
            expect(enRes.activeScope.market.countries[0].translations).toEqual(
                expect.arrayContaining([
                    { languageCode: LanguageCode.en, name: 'Testland EN' },
                    { languageCode: LanguageCode.de, name: 'Testland DE' },
                ]),
            );

            const deRes = await shopClient.query(
                shopActiveEnvironmentDocument,
                {},
                { languageCode: LanguageCode.de },
            );
            expect(deRes.activeScope.market.countries[0].name).toBe('Testland DE');

            // Query in EN again to confirm the cached Country was not mutated to DE
            const enResAgain = await shopClient.query(
                shopActiveEnvironmentDocument,
                {},
                { languageCode: LanguageCode.en },
            );
            expect(enResAgain.activeScope.market.countries[0].name).toBe('Testland EN');
        });

        it('exposes public Store custom fields in Shop API and hides private ones', async () => {
            await adminClient.query(
                gql`
                    mutation ($input: UpdateStoreInput!) {
                        updateStore(input: $input) {
                            id
                        }
                    }
                `,
                {
                    input: {
                        id: storeB.storeId,
                        customFields: {
                            publicTag: 'flagship',
                            internalNote: 'secret-note',
                        },
                    },
                },
            );

            shopClient.setChannelToken(storeB.token);
            const res = await shopClient.query(gql`
                query {
                    activeScope {
                        store {
                            id
                            customFields {
                                publicTag
                            }
                        }
                    }
                }
            `);
            expect(res.activeScope.store.customFields.publicTag).toBe('flagship');

            await expect(
                shopClient.query(gql`
                    query {
                        activeScope {
                            store {
                                id
                                customFields {
                                    internalNote
                                }
                            }
                        }
                    }
                `),
            ).rejects.toThrow('Cannot query field "internalNote"');
        });

        it('does not expose Admin-only fields on Store, Market or SalesChannel in Shop API', async () => {
            shopClient.setChannelToken(storeB.token);
            const forbiddenQueries: Array<[string, string]> = [
                [
                    'query { activeScope { store { pool { id } } } }',
                    'Cannot query field "pool" on type "Store"',
                ],
                [
                    'query { activeScope { store { globalCatalog } } }',
                    'Cannot query field "globalCatalog" on type "Store"',
                ],
                [
                    'query { activeScope { store { defaultSalesChannel { token } } } }',
                    'Cannot query field "defaultSalesChannel" on type "Store"',
                ],
                [
                    'query { activeScope { store { markets { totalItems } } } }',
                    'Cannot query field "markets" on type "Store"',
                ],
                [
                    'query { activeScope { store { salesChannels { totalItems } } } }',
                    'Cannot query field "salesChannels" on type "Store"',
                ],
                [
                    'query { activeScope { market { stockLocations { id } } } }',
                    'Cannot query field "stockLocations" on type "Market"',
                ],
                [
                    'query { activeScope { market { assortmentProductIds } } }',
                    'Cannot query field "assortmentProductIds" on type "Market"',
                ],
                [
                    'query { activeScope { market { assortmentVariantIds } } }',
                    'Cannot query field "assortmentVariantIds" on type "Market"',
                ],
                [
                    'query { activeScope { salesChannel { assortment } } }',
                    'Cannot query field "assortment" on type "SalesChannel"',
                ],
                [
                    'query { activeScope { salesChannel { assortmentProductIds } } }',
                    'Cannot query field "assortmentProductIds" on type "SalesChannel"',
                ],
                [
                    'query { activeScope { salesChannel { assortmentVariantIds } } }',
                    'Cannot query field "assortmentVariantIds" on type "SalesChannel"',
                ],
                [
                    'query { activeScope { salesChannel { stockLocations { id } } } }',
                    'Cannot query field "stockLocations" on type "SalesChannel"',
                ],
            ];
            for (const [query, expectedError] of forbiddenQueries) {
                await expect(shopClient.query(gql(query))).rejects.toThrow(expectedError);
            }
        });
    });

    describe('StoreEvent lifecycle', () => {
        it('publishes StoreEvent on create, update (after customFields), and delete (only when DELETED)', async () => {
            const events: StoreEvent[] = [];
            const sub = server.app
                .get(EventBus)
                .ofType(StoreEvent)
                .subscribe(event => events.push(event));
            try {
                const { createStore: created } = await adminClient.query(
                    gql`
                        mutation ($input: CreateStoreInput!) {
                            createStore(input: $input) {
                                id
                                code
                                customFields {
                                    publicTag
                                }
                            }
                        }
                    `,
                    {
                        input: {
                            code: 'event-store',
                            token: 'event-store-token',
                            defaultLanguageCode: LanguageCode.en,
                            currencyCode: CurrencyCode.USD,
                            pricesIncludeTax: false,
                            defaultTaxZoneId: zoneId,
                            defaultShippingZoneId: zoneId,
                            customFields: { publicTag: 'created-tag' },
                        },
                    },
                );
                await new Promise(resolve => setTimeout(resolve, 50));
                expect(events).toHaveLength(1);
                expect(events[0].type).toBe('created');
                expect(events[0].entity.code).toBe('event-store');
                expect((events[0].entity.customFields as any).publicTag).toBe('created-tag');

                events.length = 0;
                await adminClient.query(
                    gql`
                        mutation ($input: UpdateStoreInput!) {
                            updateStore(input: $input) {
                                id
                            }
                        }
                    `,
                    {
                        input: {
                            id: created.id,
                            outOfStockThreshold: 7,
                            customFields: { publicTag: 'updated-tag' },
                        },
                    },
                );
                await new Promise(resolve => setTimeout(resolve, 50));
                expect(events).toHaveLength(1);
                expect(events[0].type).toBe('updated');
                expect(events[0].entity.outOfStockThreshold).toBe(7);
                expect((events[0].entity.customFields as any).publicTag).toBe('updated-tag');

                // Deleting Store 1 fails with NOT_DELETED and must NOT publish StoreEvent
                events.length = 0;
                const { stores } = await adminClient.query(storesDocument, {
                    options: { sort: { id: 'ASC' }, take: 1 },
                });
                const { deleteStore: refused } = await adminClient.query(deleteStoreDocument, {
                    id: stores.items[0].id,
                });
                expect(refused.result).toBe(DeletionResult.NOT_DELETED);
                await new Promise(resolve => setTimeout(resolve, 50));
                expect(events).toHaveLength(0);

                // Deleting the created Store succeeds and publishes StoreEvent 'deleted'
                const { deleteStore: deleted } = await adminClient.query(deleteStoreDocument, {
                    id: created.id,
                });
                expect(deleted.result).toBe(DeletionResult.DELETED);
                await new Promise(resolve => setTimeout(resolve, 50));
                expect(events).toHaveLength(1);
                expect(events[0].type).toBe('deleted');
                expect(events[0].entity.code).toBe('event-store');
            } finally {
                sub.unsubscribe();
            }
        });
    });

    describe('Headerless @Allow(Permission.Authenticated) for multi-scope administrators', () => {
        const ACTIVE_SCOPE_QUERY = gql`
            query {
                activeScope {
                    isGlobal
                    store {
                        id
                    }
                    seller {
                        id
                    }
                }
            }
        `;
        const GLOBAL_SETTINGS_QUERY = gql`
            query {
                globalSettings {
                    id
                    availableLanguages
                }
            }
        `;
        const GET_SETTINGS_STORE_VALUE = gql`
            query ($key: String!) {
                getSettingsStoreValue(key: $key)
            }
        `;
        const SET_SETTINGS_STORE_VALUE = gql`
            mutation ($input: SettingsStoreInput!) {
                setSettingsStoreValue(input: $input) {
                    key
                    result
                    error
                }
            }
        `;
        const MARKET_CURRENCY_CODES_QUERY = gql`
            query {
                marketCurrencyCodes
            }
        `;
        const ENTITY_DUPLICATORS_QUERY = gql`
            query {
                entityDuplicators {
                    code
                }
            }
        `;
        const DUPLICATE_ENTITY_MUTATION = gql`
            mutation ($input: DuplicateEntityInput!) {
                duplicateEntity(input: $input) {
                    ... on DuplicateEntitySuccess {
                        newEntityId
                    }
                    ... on DuplicateEntityError {
                        errorCode
                        message
                        duplicationError
                    }
                }
            }
        `;
        const SLUG_FOR_ENTITY_QUERY = gql`
            query ($input: SlugForEntityInput!) {
                slugForEntity(input: $input)
            }
        `;
        const ORDERS_QUERY = gql`
            query {
                orders(options: { take: 1 }) {
                    totalItems
                }
            }
        `;
        const PRODUCTS_QUERY = gql`
            query {
                products(options: { take: 1 }) {
                    totalItems
                }
            }
        `;
        const UPDATE_GLOBAL_SETTINGS = gql`
            mutation {
                updateGlobalSettings(input: { availableLanguages: [en] }) {
                    ... on GlobalSettings {
                        id
                    }
                }
            }
        `;

        it('allows a multi-Store admin (no global role) to query Authenticated endpoints headerless while denying domain queries and unscoped slugForEntity', async () => {
            const { globalSettings: expectedGlobalSettings } = await adminClient.query(GLOBAL_SETTINGS_QUERY);
            const { stores: allStores } = await adminClient.query(storesDocument);
            const uncoveredStoreId = allStores.items.find(
                s => s.id !== storeA.storeId && s.id !== storeB.storeId,
            )?.id;
            expect(uncoveredStoreId).toBeDefined();

            await adminClient.query(SET_SETTINGS_STORE_VALUE, {
                input: { key: 'storeTest.globalBanner', value: 'hello-world' },
            });

            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'multi-store-ops',
                    description: 'Multi-store ops',
                    permissions: [Permission.ReadSettings, Permission.ReadOrder, Permission.ReadProduct],
                },
            });
            await createAdmin('multi-store-ops', [
                { roleId: createRole.id, scope: storeScope(storeA.storeId) },
                { roleId: createRole.id, scope: storeScope(storeB.storeId) },
            ]);
            await adminClient.asUserWithCredentials('multi-store-ops@stores.test', PASSWORD);
            adminClient.setStoreHeader(undefined);
            adminClient.setSellerHeader(undefined);
            adminClient.setChannelToken(null);
            adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);

            const { stores } = await adminClient.query(storesDocument);
            expect(stores.items.map(s => s.id).sort()).toEqual([storeA.storeId, storeB.storeId].sort());

            const { store: covered } = await adminClient.query(storeDocument, { id: storeA.storeId });
            expect(covered?.id).toBe(storeA.storeId);
            const { store: uncovered } = await adminClient.query(storeDocument, {
                id: uncoveredStoreId as string,
            });
            expect(uncovered).toBeNull();

            const { activeScope } = await adminClient.query(ACTIVE_SCOPE_QUERY);
            expect(activeScope).toEqual({ isGlobal: false, store: null, seller: null });

            const { globalSettings } = await adminClient.query(GLOBAL_SETTINGS_QUERY);
            expect(globalSettings.id).toBe(expectedGlobalSettings.id);

            const { getSettingsStoreValue } = await adminClient.query(GET_SETTINGS_STORE_VALUE, {
                key: 'storeTest.globalBanner',
            });
            expect(getSettingsStoreValue).toBe('hello-world');

            // Writing a global SettingsStore field without global permissions is refused
            const { setSettingsStoreValue } = await adminClient.query(SET_SETTINGS_STORE_VALUE, {
                input: { key: 'storeTest.globalBanner', value: 'tampered' },
            });
            expect(setSettingsStoreValue.result).toBe(false);

            // marketCurrencyCodes and slugForEntity require an active scope (global, Store, or Seller)
            await expect(adminClient.query(MARKET_CURRENCY_CODES_QUERY)).rejects.toThrow(NOT_AUTHORIZED);

            // Other @Allow(Permission.Authenticated) endpoints behave safely when unscoped
            const { entityDuplicators } = await adminClient.query(ENTITY_DUPLICATORS_QUERY);
            expect(entityDuplicators.map((d: { code: string }) => d.code)).toContain('product-duplicator');
            const { duplicateEntity } = await adminClient.query(DUPLICATE_ENTITY_MUTATION, {
                input: {
                    entityName: 'Product',
                    entityId: 'T_1',
                    duplicatorInput: { code: 'product-duplicator', arguments: [] },
                },
            });
            expect(duplicateEntity.errorCode).toBe('DUPLICATE_ENTITY_ERROR');

            await expect(
                adminClient.query(SLUG_FOR_ENTITY_QUERY, {
                    input: { entityName: 'Product', fieldName: 'slug', inputValue: 'Test Product' },
                }),
            ).rejects.toThrow(NOT_AUTHORIZED);

            // Store-scoped domain queries and global mutations MUST still be denied headerless
            await expect(adminClient.query(ORDERS_QUERY)).rejects.toThrow(NOT_AUTHORIZED);
            await expect(adminClient.query(PRODUCTS_QUERY)).rejects.toThrow(NOT_AUTHORIZED);
            await expect(adminClient.query(UPDATE_GLOBAL_SETTINGS)).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('allows a multi-Seller admin (no global or Store role) to query Authenticated endpoints headerless while denying domain queries', async () => {
            const { globalSettings: expectedGlobalSettings } = await adminClient.query(GLOBAL_SETTINGS_QUERY);
            const { createSeller } = await adminClient.query(gql`
                mutation {
                    createSeller(input: { name: "Second Seller" }) {
                        id
                    }
                }
            `);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'multi-seller-ops',
                    description: 'Multi-seller ops',
                    permissions: [Permission.ReadCatalog],
                },
            });
            await createAdmin('multi-seller-ops', [
                { roleId: createRole.id, scope: sellerScope(sellerId) },
                { roleId: createRole.id, scope: sellerScope(createSeller.id) },
            ]);
            await adminClient.asUserWithCredentials('multi-seller-ops@stores.test', PASSWORD);
            adminClient.setStoreHeader(undefined);
            adminClient.setSellerHeader(undefined);
            adminClient.setChannelToken(null);
            adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);

            const { stores } = await adminClient.query(storesDocument);
            expect(stores.totalItems).toBe(0);

            const { activeScope } = await adminClient.query(ACTIVE_SCOPE_QUERY);
            expect(activeScope).toEqual({ isGlobal: false, store: null, seller: null });

            const { globalSettings } = await adminClient.query(GLOBAL_SETTINGS_QUERY);
            expect(globalSettings.id).toBe(expectedGlobalSettings.id);

            await expect(adminClient.query(ORDERS_QUERY)).rejects.toThrow(NOT_AUTHORIZED);
            await expect(adminClient.query(PRODUCTS_QUERY)).rejects.toThrow(NOT_AUTHORIZED);
        });

        it('still denies unauthenticated requests to Authenticated endpoints', async () => {
            await adminClient.asAnonymousUser();
            adminClient.setStoreHeader(undefined);
            adminClient.setSellerHeader(undefined);
            adminClient.setChannelToken(null);
            adminClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);

            await expect(adminClient.query(storesDocument)).rejects.toThrow(NOT_AUTHORIZED);
            await expect(adminClient.query(ACTIVE_SCOPE_QUERY)).rejects.toThrow(NOT_AUTHORIZED);
            await expect(adminClient.query(GLOBAL_SETTINGS_QUERY)).rejects.toThrow(NOT_AUTHORIZED);
        });
    });
});
