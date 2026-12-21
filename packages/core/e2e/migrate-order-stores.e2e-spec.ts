import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { TransactionalConnection } from '@vendure/core';
import { migrateOrdersToStores } from '@vendure/core/upgrade';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { LoadedFixture, loadFixture, regions, v3ChannelFixtures } from './fixtures/v3-channels';
import {
    clearOrderScopes,
    orderStoresMigrationSuite,
    readOrderScopes,
} from './utils/order-stores-migration-suite';

// The multivendor fixture needs a plugin, so it runs in migrate-order-stores-multivendor.e2e-spec.ts
describe('migrateOrdersToStores()', () => {
    orderStoresMigrationSuite(v3ChannelFixtures, testConfig());

    describe('an Order in a currency which its Store has no Market in', () => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;

        beforeAll(async () => {
            loaded = await loadFixture({ ...regions, name: 'regions_orders_currency' }, testConfig());
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('gets its Store and SalesChannel, keeps a null Market, and is listed', async () => {
            const esc = (name: string) => queryRunner.connection.driver.escape(name);
            const [first] = await readOrderScopes(queryRunner);
            await queryRunner.query(
                `UPDATE ${esc('order')} SET ${esc('currencyCode')} = 'JPY' WHERE ${esc('id')} = ${first.id}`,
            );
            await clearOrderScopes(queryRunner, `WHERE ${esc('id')} = ${first.id}`);

            const result = await migrateOrdersToStores(queryRunner);

            // It is listed, not counted as migrated
            expect(result.migrated).toBe(0);
            expect(result.withoutMarket).toEqual([
                { storeId: expect.anything(), currencyCode: 'JPY', orderCount: 1 },
            ]);
            const [order] = await readOrderScopes(queryRunner);
            expect(order).toEqual({ ...first, currencyCode: 'JPY', market: null });

            // It is read again on the next run, and still has no Market
            expect((await migrateOrdersToStores(queryRunner)).withoutMarket).toHaveLength(1);
        });
    });
});
