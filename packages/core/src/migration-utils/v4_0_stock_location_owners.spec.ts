import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { describe, expect, it, vi } from 'vitest';

import '../entity/index';
import { migrateStockLocationOwners } from './v4_0_stock_location_owners';

describe('migrateStockLocationOwners()', () => {
    it('excludes pure Seller channel IDs when choosing ownerStoreId', async () => {
        const update = vi.fn().mockResolvedValue(undefined);
        const insertedStoreLinks: Array<{ stockLocationId: number; storeId: number }> = [];

        const driver = {
            options: {},
            database: undefined,
            buildTableName: (name: string) => name,
            escape: (name: string) => `"${name}"`,
            escapeQueryWithParameters: (sql: string, params: Record<string, any>) => [
                sql,
                Object.values(params),
            ],
        };

        const queryRunner: any = {
            connection: {
                options: { type: 'sqlite' },
                driver,
            },
            hasTable: vi.fn(async (name: string) =>
                [
                    'channel',
                    'stock_location_channels_channel',
                    'stock_location_store',
                    'v4_seller_channel',
                ].includes(name),
            ),
            query: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM "channel"')) {
                    return [
                        { id: 1, code: DEFAULT_CHANNEL_CODE, createdAt: '2024-01-01T00:00:00Z' },
                        { id: 2, code: 'seller-b', createdAt: '2024-01-02T00:00:00Z' },
                    ];
                }
                if (sql.includes('FROM "stock_location_channels_channel"')) {
                    return [
                        { stockLocationId: 10, channelId: 1 },
                        { stockLocationId: 10, channelId: 2 },
                    ];
                }
                if (sql.includes('FROM "stock_location_store"')) {
                    return [];
                }
                if (sql.includes('FROM "store"')) {
                    return [{ id: 1 }];
                }
                if (sql.includes('INSERT INTO "stock_location_store"')) {
                    insertedStoreLinks.push({ stockLocationId: params?.[0], storeId: params?.[1] });
                    return [];
                }
                return [];
            }),
        };

        queryRunner.manager = {
            queryRunner,
            connection: queryRunner.connection,
            query: vi.fn(async (sql: string) => {
                if (sql.includes('v4_seller_channel')) {
                    return [{ channelId: 2 }];
                }
                return [];
            }),
            getRepository: vi.fn(() => ({
                find: vi.fn().mockResolvedValue([{ id: 10, name: 'Seller Warehouse' }]),
                update,
            })),
        };

        const result = await migrateStockLocationOwners(queryRunner);

        expect(result).toEqual({ migrated: 1, shared: [] });
        // Must pick default Store 1, never pure Seller channel 2
        expect(update).toHaveBeenCalledWith(10, { ownerStoreId: 1 });
        expect(insertedStoreLinks).toEqual([{ stockLocationId: 10, storeId: 1 }]);
    });
});
