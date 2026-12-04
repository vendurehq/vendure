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

    it('narrows the locations to the list of the Market, and an empty list inherits', async () => {
        const market = await createMarket(adminClient, {
            code: 'pickup',
            currencyCode: CurrencyCode.USD,
            stockLocationIds: [warehouseId],
        } as any);
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const service = server.app.get(StockLocationService);
        const withMarket = (id: string | number) =>
            ({ channelId: ctx.channelId, store: ctx.store, market: { id }, channel: ctx.channel }) as any;
        const marketId = Number(market.id.replace('T_', ''));
        expect(await service.getUsableStockLocationIds(withMarket(marketId))).toHaveLength(1);
        const empty = await createMarket(adminClient, { code: 'all', currencyCode: CurrencyCode.USD });
        expect(
            await service.getUsableStockLocationIds(withMarket(Number(empty.id.replace('T_', '')))),
        ).toHaveLength(2);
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
        expect(delivered[0].location.id).not.toBe(warehouse);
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
});
