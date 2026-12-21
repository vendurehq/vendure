/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    mergeConfig,
    Order,
    OrderService,
    RequestContextService,
    StockLocation,
    StockLocationService,
    StockLocationStore,
    TransactionalConnection,
} from '@vendure/core';
import { migrateStockLocationOwners } from '@vendure/core/upgrade';
import {
    createMarket,
    createSalesChannel,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addItemToOrderDocument } from './graphql/shop-definitions';
import { storeScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';
import { assignStockLocationsToStores, removeStockLocationsFromStores } from './utils/store-stock-locations';

/**
 * StockLocations are owned by one Store and assigned to others, and the locations which serve a
 * request are narrowed by its Market. This is a suite of its own because it needs a second
 * Store with its own administrator, which the StockLocation CRUD suite does not set up.
 */

const STORE_B_TOKEN = 'stock-store-b';

const CREATE_LOCATION = gql`
    mutation CreateLocation($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
            owner {
                storeId
            }
        }
    }
`;
const UPDATE_LOCATION = gql`
    mutation UpdateLocation($input: UpdateStockLocationInput!) {
        updateStockLocation(input: $input) {
            id
        }
    }
`;
const SET_STOCK = gql`
    mutation SetStock($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`;
const STOCK = gql`
    query Stock {
        productVariant(id: "T_1") {
            stockOnHand
            stockAllocated
        }
    }
`;

describe('StockLocation owners and resolution', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(mergeConfig(testConfig(), {}));
    // The Store which a new install starts with
    const defaultStoreId = 'T_1';
    let storeBId: string;
    let defaultLocationId: string;
    let warehouseId: string;

    function decodeId(id: string) {
        return Number(server.app.get(ConfigService).entityOptions.entityIdStrategy.decodeId(id));
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // A StockLocation is created in a Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { stockLocations } = await adminClient.query(gql`
            query {
                stockLocations {
                    items {
                        id
                    }
                }
            }
        `);
        defaultLocationId = stockLocations.items[0].id;
        const createdStore = await createStore(adminClient, {
            code: 'stock-b',
            token: STORE_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        storeBId = createdStore.storeId;
        await listProductsInStores(adminClient, ['T_1'], [storeBId]);
        // Roles and assignments across Stores are made in a global context
        adminClient.setSalesChannelToken(null);
        const { createRole } = await adminClient.query(
            gql`
                mutation ($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: 'stock-admin-b',
                    description: 'Store B stock admin',
                    permissions: ['ReadStockLocation', 'UpdateStockLocation', 'ReadCatalog', 'UpdateCatalog'],
                },
            },
        );
        await adminClient.query(
            gql`
                mutation ($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: 'B',
                    lastName: 'Admin',
                    emailAddress: 'b@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeBId) }],
                },
            },
        );
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createStockLocation } = await adminClient.query(CREATE_LOCATION, {
            input: { name: 'Warehouse' },
        });
        warehouseId = createStockLocation.id;
        expect(createStockLocation.owner.storeId).toBe(defaultStoreId);
        await assignStockLocationsToStores(adminClient, [warehouseId], [storeBId]);
        await adminClient.query(SET_STOCK, {
            input: [
                {
                    id: 'T_1',
                    trackInventory: 'TRUE',
                    stockLevels: [
                        { stockLocationId: defaultLocationId, stockOnHand: 5 },
                        { stockLocationId: warehouseId, stockOnHand: 20 },
                    ],
                },
            ],
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('serves both Stores from a shared location', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        expect((await adminClient.query(STOCK)).productVariant.stockOnHand).toBe(25);
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        expect((await adminClient.query(STOCK)).productVariant.stockOnHand).toBe(20);
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    });

    it('lets only the owner edit the location and its stock', async () => {
        await adminClient.asUserWithCredentials('b@test.com', 'test');
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        await expect(
            adminClient.query(UPDATE_LOCATION, { input: { id: warehouseId, name: 'Renamed' } }),
        ).rejects.toThrow('You are not currently authorized');
        await expect(
            adminClient.query(SET_STOCK, {
                input: [{ id: 'T_1', stockLevels: [{ stockLocationId: warehouseId, stockOnHand: 1 }] }],
            }),
        ).rejects.toThrow('You are not currently authorized');
        // Sending an unchanged level is not an edit.
        await adminClient.query(SET_STOCK, {
            input: [{ id: 'T_1', stockLevels: [{ stockLocationId: warehouseId, stockOnHand: 20 }] }],
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await adminClient.asSuperAdmin();
    });

    it('refuses to remove a location from its owner Store', async () => {
        // The default Store refuses every removal, so the owner here is another Store.
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        const { createStockLocation } = await adminClient.query(CREATE_LOCATION, {
            input: { name: 'Owned by B' },
        });
        // A global context sees the location of Store B
        adminClient.setSalesChannelToken(null);
        await expect(
            removeStockLocationsFromStores(adminClient, [createStockLocation.id], [storeBId]),
        ).rejects.toThrow('A StockLocation cannot be removed from the Store which owns it');
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockLocation)
            .delete(decodeId(createStockLocation.id));
    });

    it('refuses a Market list with a location of another Store', async () => {
        const { createStockLocation } = await (async () => {
            adminClient.setSalesChannelToken(STORE_B_TOKEN);
            const result = await adminClient.query(CREATE_LOCATION, { input: { name: 'B only' } });
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            return result;
        })();
        const storeBOnly = createStockLocation.id;
        await expect(
            createMarket(adminClient, {
                code: 'foreign',
                currencyCode: CurrencyCode.USD,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: false,
                stockLocationIds: [storeBOnly],
            }),
        ).rejects.toThrow('No StockLocation with the id');
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockLocation)
            .delete(decodeId(storeBOnly));
    });

    it('narrows the locations to the list of the Market, and an empty list inherits', async () => {
        const market = await createMarket(adminClient, {
            code: 'pickup',
            currencyCode: CurrencyCode.USD,
            stockLocationIds: [warehouseId],
        });
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        const service = server.app.get(StockLocationService);
        const withMarket = (id: string | number) =>
            ({ storeId: ctx.storeId, store: ctx.store, market: { id } }) as any;
        const marketId = decodeId(market.id);
        expect(await service.getUsableStockLocationIds(withMarket(marketId))).toEqual([
            decodeId(warehouseId),
        ]);
        const empty = await createMarket(adminClient, { code: 'all', currencyCode: CurrencyCode.USD });
        expect((await service.getUsableStockLocationIds(withMarket(decodeId(empty.id)))).sort()).toEqual(
            [defaultLocationId, warehouseId].map(id => decodeId(id)),
        );
    });

    it("narrows the locations by the list of the SalesChannel too, within the Market's", async () => {
        const service = server.app.get(StockLocationService);
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        const { markets } = await adminClient.query(gql`
            query {
                markets {
                    items {
                        id
                        code
                    }
                }
            }
        `);
        const marketOf = (code: string) =>
            decodeId(markets.items.find((m: { code: string }) => m.code === code).id);
        const [pickup, all] = [marketOf('pickup'), marketOf('all')];
        const till = await createSalesChannel(adminClient, {
            code: 'till',
            stockLocationIds: [defaultLocationId],
        });
        const at = (marketId: string | number, salesChannelId: string) =>
            ({
                storeId: ctx.storeId,
                store: ctx.store,
                market: { id: marketId },
                salesChannel: { id: decodeId(salesChannelId) },
            }) as any;
        expect(await service.getUsableStockLocationIds(at(all, till.id))).toEqual([
            decodeId(defaultLocationId),
        ]);
        // The Market's list and the SalesChannel's have no location in common
        expect(await service.getUsableStockLocationIds(at(pickup, till.id))).toEqual([]);
        await expect(
            createSalesChannel(adminClient, { code: 'nowhere', stockLocationIds: ['T_999'] }),
        ).rejects.toThrow('No StockLocation with the id');
        // Shop API requests in a Store with one SalesChannel need no token
        await adminClient.query(
            gql`
                mutation ($id: ID!) {
                    deleteSalesChannel(id: $id) {
                        result
                    }
                }
            `,
            { id: till.id },
        );
    });

    it('allocates an order for collection from the collect-at location only', async () => {
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        const connection = server.app.get(TransactionalConnection);
        const order = await connection.rawConnection
            .getRepository(Order)
            .findOneOrFail({ where: {}, order: { id: 'DESC' }, relations: { lines: true } });
        const warehouse = decodeId(warehouseId);
        const orderService = server.app.get(OrderService);
        const locations = server.app.get(StockLocationService);
        await orderService.setCollectAtStockLocation(ctx, order.id, warehouse);
        const collected = await locations.getAllocationLocations(ctx, order.lines[0], 1);
        expect(collected.map(l => l.location.id)).toEqual([warehouse]);
        await orderService.setCollectAtStockLocation(ctx, order.id, null);
        const delivered = await locations.getAllocationLocations(
            await server.app.get(RequestContextService).create({
                apiType: 'admin',
                salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
            }),
            order.lines[0],
            1,
        );
        const defaultLocation = decodeId(defaultLocationId);
        expect(delivered.map(l => l.location.id)).toEqual([defaultLocation]);

        // A collect-at location which does not serve the Store is ignored
        const { createStockLocation } = await adminClient.query(CREATE_LOCATION, {
            input: { name: 'Pop-up' },
        });
        const popUp = decodeId(createStockLocation.id);
        await orderService.setCollectAtStockLocation(ctx, order.id, popUp);
        // The location serves the Store of its owner and the Stores of its assignments
        await connection.rawConnection.getRepository(StockLocationStore).delete({ stockLocationId: popUp });
        await connection.rawConnection.getRepository(StockLocation).update(popUp, { ownerStoreId: null });
        const afterRemoval = await locations.getAllocationLocations(
            await server.app.get(RequestContextService).create({
                apiType: 'admin',
                salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
            }),
            order.lines[0],
            1,
        );
        expect(afterRemoval.map(l => l.location.id)).toEqual([defaultLocation]);
        await connection.rawConnection.getRepository(StockLocation).delete(popUp);
    });

    /**
     * The migration reads the v3 `channel` table, which v4 does not have. It is built from the
     * Stores, which have the ids of their Channels, for the length of the callback.
     */
    async function withV3ChannelTable<T>(callback: (queryRunner: QueryRunner) => Promise<T>): Promise<T> {
        const queryRunner = server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        const dateType = queryRunner.connection.options.type === 'postgres' ? 'timestamp' : 'datetime';
        try {
            await queryRunner.query(
                `CREATE TABLE ${esc('channel')} (${esc('id')} integer PRIMARY KEY, ${esc('code')} varchar(255) NOT NULL, ${esc('createdAt')} ${dateType} NOT NULL)`,
            );
            await queryRunner.query(
                `INSERT INTO ${esc('channel')} (${esc('id')}, ${esc('code')}, ${esc('createdAt')})
                 SELECT ${esc('id')}, CASE WHEN ${esc('id')} = 1 THEN '__default_channel__' ELSE ${esc('code')} END, ${esc('createdAt')}
                 FROM ${esc('store')}`,
            );
            return await callback(queryRunner);
        } finally {
            await queryRunner.query(`DROP TABLE IF EXISTS ${esc('channel')}`);
            await queryRunner.release();
        }
    }

    it('migrates v3 locations to owners', async () => {
        const connection = server.app.get(TransactionalConnection);
        await connection.rawConnection
            .getRepository(StockLocation)
            .createQueryBuilder()
            .update()
            .set({ ownerStoreId: null })
            .execute();
        await withV3ChannelTable(async queryRunner => {
            const result = await migrateStockLocationOwners(queryRunner);
            expect(result).toEqual({ migrated: 2, shared: [] });
            expect(await migrateStockLocationOwners(queryRunner)).toEqual({ migrated: 0, shared: [] });
        });
        const locations = await connection.rawConnection
            .getRepository(StockLocation)
            .find({ order: { id: 'ASC' } });
        // The warehouse is in exactly one Store besides the default one, so it belongs there.
        expect(locations.map(l => String(l.ownerStoreId))).toEqual([
            String(decodeId(defaultStoreId)),
            String(decodeId(storeBId)),
        ]);
    });

    it('reports the migrated locations which several Stores share', async () => {
        const connection = server.app.get(TransactionalConnection);
        const createdStore = await createStore(adminClient, {
            code: 'stock-c',
            token: 'stock-store-c',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        await assignStockLocationsToStores(adminClient, [warehouseId], [createdStore.storeId]);
        const warehouse = decodeId(warehouseId);
        await connection.rawConnection.getRepository(StockLocation).update(warehouse, { ownerStoreId: null });
        const result = await withV3ChannelTable(queryRunner => migrateStockLocationOwners(queryRunner));
        expect(result.shared.map(l => [l.stockLocationId, l.ownerStoreId, l.storeIds.length])).toEqual([
            [warehouse, decodeId(defaultStoreId), 3],
        ]);
    });
});
