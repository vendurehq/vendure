/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    mergeConfig,
    migrateStockLocationOwners,
    Order,
    OrderService,
    RequestContextService,
    StockLocation,
    StockLocationService,
    TransactionalConnection,
} from '@vendure/core';
import { createMarket, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { addItemToOrderDocument } from './graphql/shop-definitions';

/**
 * StockLocations are owned by one Store and assigned to others, and the locations which serve a
 * request are narrowed by its Market. This is a suite of its own because it needs a second
 * Channel with its own administrator, which the StockLocation CRUD suite does not set up.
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
const ASSIGN_LOCATIONS = gql`
    mutation AssignLocations($input: AssignStockLocationsToChannelInput!) {
        assignStockLocationsToChannel(input: $input) {
            id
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
    let defaultStoreId: string;
    let storeBId: string;
    let defaultLocationId: string;
    let warehouseId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { activeChannel, stockLocations } = await adminClient.query(gql`
            query {
                activeChannel {
                    id
                }
                stockLocations {
                    items {
                        id
                    }
                }
            }
        `);
        defaultStoreId = activeChannel.id;
        defaultLocationId = stockLocations.items[0].id;
        const { createChannel } = await adminClient.query(
            gql`
                mutation ($input: CreateChannelInput!) {
                    createChannel(input: $input) {
                        ... on Channel {
                            id
                        }
                    }
                }
            `,
            {
                input: {
                    code: 'stock-b',
                    token: STORE_B_TOKEN,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            },
        );
        storeBId = createChannel.id;
        await adminClient.query(
            gql`
                mutation ($input: AssignProductsToChannelInput!) {
                    assignProductsToChannel(input: $input) {
                        id
                    }
                }
            `,
            { input: { productIds: ['T_1'], channelId: storeBId } },
        );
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
                    roleAssignments: [{ roleId: createRole.id, channelId: storeBId }],
                },
            },
        );
        const { createStockLocation } = await adminClient.query(CREATE_LOCATION, {
            input: { name: 'Warehouse' },
        });
        warehouseId = createStockLocation.id;
        expect(createStockLocation.owner.storeId).toBe(defaultStoreId);
        await adminClient.query(ASSIGN_LOCATIONS, {
            input: { stockLocationIds: [warehouseId], channelId: storeBId },
        });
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
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        expect((await adminClient.query(STOCK)).productVariant.stockOnHand).toBe(25);
        adminClient.setChannelToken(STORE_B_TOKEN);
        expect((await adminClient.query(STOCK)).productVariant.stockOnHand).toBe(20);
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    });

    it('lets only the owner edit the location and its stock', async () => {
        await adminClient.asUserWithCredentials('b@test.com', 'test');
        adminClient.setChannelToken(STORE_B_TOKEN);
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
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.asSuperAdmin();
    });

    it('refuses to remove a location from the Channel of its owner', async () => {
        // The default Channel refuses every removal, so the owner here is another Store.
        adminClient.setChannelToken(STORE_B_TOKEN);
        const { createStockLocation } = await adminClient.query(CREATE_LOCATION, {
            input: { name: 'Owned by B' },
        });
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await expect(
            adminClient.query(
                gql`
                    mutation ($input: RemoveStockLocationsFromChannelInput!) {
                        removeStockLocationsFromChannel(input: $input) {
                            id
                        }
                    }
                `,
                { input: { stockLocationIds: [createStockLocation.id], channelId: storeBId } },
            ),
        ).rejects.toThrow('A StockLocation cannot be removed from the Channel of the Store which owns it');
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockLocation)
            .delete(Number(createStockLocation.id.replace('T_', '')));
    });

    it('refuses a Market list with a location of another Store', async () => {
        const { createStockLocation } = await (async () => {
            adminClient.setChannelToken(STORE_B_TOKEN);
            const result = await adminClient.query(CREATE_LOCATION, { input: { name: 'B only' } });
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            return result;
        })();
        // It is also assigned to the default Channel, as every new location is
        const storeBOnly = createStockLocation.id;
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .relation(StockLocation, 'channels')
            .of(Number(storeBOnly.replace('T_', '')))
            .remove(Number(defaultStoreId.replace('T_', '')));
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
            .delete(Number(storeBOnly.replace('T_', '')));
    });

    it('narrows the locations to the list of the Market, and an empty list inherits', async () => {
        const market = await createMarket(adminClient, {
            code: 'pickup',
            currencyCode: CurrencyCode.USD,
            stockLocationIds: [warehouseId],
        });
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const service = server.app.get(StockLocationService);
        const withMarket = (id: string | number) =>
            ({ channelId: ctx.channelId, store: ctx.store, market: { id }, channel: ctx.channel }) as any;
        const marketId = Number(market.id.replace('T_', ''));
        expect(await service.getUsableStockLocationIds(withMarket(marketId))).toEqual([
            Number(warehouseId.replace('T_', '')),
        ]);
        const empty = await createMarket(adminClient, { code: 'all', currencyCode: CurrencyCode.USD });
        expect(
            (await service.getUsableStockLocationIds(withMarket(Number(empty.id.replace('T_', ''))))).sort(),
        ).toEqual([defaultLocationId, warehouseId].map(id => Number(id.replace('T_', ''))));
    });

    it('allocates an order for collection from the collect-at location only', async () => {
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const connection = server.app.get(TransactionalConnection);
        const order = await connection.rawConnection
            .getRepository(Order)
            .findOneOrFail({ where: {}, order: { id: 'DESC' }, relations: { lines: true } });
        const warehouse = Number(warehouseId.replace('T_', ''));
        const orderService = server.app.get(OrderService);
        const locations = server.app.get(StockLocationService);
        await orderService.setCollectAtStockLocation(ctx, order.id, warehouse);
        const collected = await locations.getAllocationLocations(ctx, order.lines[0], 1);
        expect(collected.map(l => l.location.id)).toEqual([warehouse]);
        await orderService.setCollectAtStockLocation(ctx, order.id, null);
        const delivered = await locations.getAllocationLocations(
            await server.app.get(RequestContextService).create({ apiType: 'admin' }),
            order.lines[0],
            1,
        );
        const defaultLocation = Number(defaultLocationId.replace('T_', ''));
        expect(delivered.map(l => l.location.id)).toEqual([defaultLocation]);

        // A collect-at location which no longer serves the Store is ignored
        const { createStockLocation } = await adminClient.query(CREATE_LOCATION, {
            input: { name: 'Pop-up' },
        });
        const popUp = Number(createStockLocation.id.replace('T_', ''));
        await orderService.setCollectAtStockLocation(ctx, order.id, popUp);
        await connection.rawConnection
            .createQueryBuilder()
            .relation(StockLocation, 'channels')
            .of(popUp)
            .remove(ctx.channelId);
        await connection.rawConnection.getRepository(StockLocation).update(popUp, { ownerStoreId: null });
        const afterRemoval = await locations.getAllocationLocations(
            await server.app.get(RequestContextService).create({ apiType: 'admin' }),
            order.lines[0],
            1,
        );
        expect(afterRemoval.map(l => l.location.id)).toEqual([defaultLocation]);
        await connection.rawConnection.getRepository(StockLocation).delete(popUp);
    });

    it('migrates v3 locations to owners', async () => {
        const connection = server.app.get(TransactionalConnection);
        await connection.rawConnection
            .getRepository(StockLocation)
            .createQueryBuilder()
            .update()
            .set({ ownerStoreId: null })
            .execute();
        const queryRunner = connection.rawConnection.createQueryRunner();
        const result = await migrateStockLocationOwners(queryRunner);
        expect(result).toEqual({ migrated: 2, shared: [] });
        expect(await migrateStockLocationOwners(queryRunner)).toEqual({ migrated: 0, shared: [] });
        await queryRunner.release();
        const locations = await connection.rawConnection
            .getRepository(StockLocation)
            .find({ order: { id: 'ASC' } });
        // The warehouse is in exactly one Channel besides the default one, so it belongs there.
        expect(locations.map(l => String(l.ownerStoreId))).toEqual([
            defaultStoreId.replace('T_', ''),
            storeBId.replace('T_', ''),
        ]);
    });

    it('reports the migrated locations which several Stores share', async () => {
        const connection = server.app.get(TransactionalConnection);
        const { createChannel } = await adminClient.query(
            gql`
                mutation ($input: CreateChannelInput!) {
                    createChannel(input: $input) {
                        ... on Channel {
                            id
                        }
                    }
                }
            `,
            {
                input: {
                    code: 'stock-c',
                    token: 'stock-store-c',
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            },
        );
        await adminClient.query(ASSIGN_LOCATIONS, {
            input: { stockLocationIds: [warehouseId], channelId: createChannel.id },
        });
        const warehouse = Number(warehouseId.replace('T_', ''));
        await connection.rawConnection.getRepository(StockLocation).update(warehouse, { ownerStoreId: null });
        const queryRunner = connection.rawConnection.createQueryRunner();
        const result = await migrateStockLocationOwners(queryRunner);
        await queryRunner.release();
        expect(result.shared.map(l => [l.stockLocationId, l.ownerStoreId, l.storeIds.length])).toEqual([
            [warehouse, Number(defaultStoreId.replace('T_', '')), 3],
        ]);
    });
});
