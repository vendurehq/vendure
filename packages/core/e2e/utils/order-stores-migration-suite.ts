import { TEST_SETUP_TIMEOUT_MS } from '@tools/e2e/test-config';
import { TransactionalConnection, VendureConfig } from '@vendure/core';
import {
    assertOrderStoresMigrated,
    requireOrderStores,
    withPendingOrderStoreColumnNullable,
} from '@vendure/core/dist/migration-utils/v4_0_order_stores';
import { migrateOrdersToStores } from '@vendure/core/upgrade';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withSqliteForeignKeysOff } from '../../src/migration-utils/migration-sql';
import { FixtureDefinition, LoadedFixture, loadFixture } from '../fixtures/v3-channels';

const COLUMNS = ['storeId', 'marketId', 'salesChannelId'];

/**
 * The Store, Market and SalesChannel of each Order by code, in the order of the Order ids. The
 * ids of the Orders are not stable, so the snapshot shows the codes.
 */
export async function readOrderScopes(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<Record<string, unknown>> = await queryRunner.query(
        `SELECT o.${esc('id')} AS ${esc('id')}, o.${esc('currencyCode')} AS ${esc('currencyCode')},
                s.${esc('code')} AS ${esc('store')}, m.${esc('code')} AS ${esc('market')},
                sc.${esc('code')} AS ${esc('salesChannel')}
         FROM ${esc('order')} o
         LEFT JOIN ${esc('store')} s ON s.${esc('id')} = o.${esc('storeId')}
         LEFT JOIN ${esc('market')} m ON m.${esc('id')} = o.${esc('marketId')}
         LEFT JOIN ${esc('sales_channel')} sc ON sc.${esc('id')} = o.${esc('salesChannelId')}
         ORDER BY o.${esc('id')}`,
    );
    return rows.map(({ id, ...scope }) => ({ id: String(id), ...scope }));
}

/** The number of seller Orders */
export async function countSellerOrders(queryRunner: QueryRunner): Promise<number> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ id: unknown }> = await queryRunner.query(
        `SELECT ${esc('id')} FROM ${esc('order')} WHERE ${esc('type')} = 'Seller'`,
    );
    return rows.length;
}

export async function clearOrderScopes(queryRunner: QueryRunner, where = '') {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await makeOrderStoreNullable(queryRunner);
    const set = COLUMNS.map(c => `${esc(c)} = NULL`).join(', ');
    await queryRunner.query(`UPDATE ${esc('order')} SET ${set} ${where}`);
}

/**
 * Makes `order.storeId` nullable, as the generated v4 migration adds it to a v3 database.
 * `requireOrderStores()`, which `removeLegacyChannelTables()` calls, makes it NOT NULL again.
 */
export async function makeOrderStoreNullable(queryRunner: QueryRunner) {
    const table = await queryRunner.getTable('order');
    const column = table?.findColumnByName('storeId');
    if (table && column && !column.isNullable) {
        const nullable = column.clone();
        nullable.isNullable = true;
        await withSqliteForeignKeysOff(queryRunner, () => queryRunner.changeColumn(table, column, nullable));
    }
}

/**
 * Clears the Store, Market and SalesChannel which each Order of the fixtures was placed with,
 * and checks that `migrateOrdersToStores()` writes them back.
 */
export function orderStoresMigrationSuite(fixtures: FixtureDefinition[], config: Required<VendureConfig>) {
    describe.each(fixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;

        beforeAll(async () => {
            loaded = await loadFixture({ ...fixture, name: `${fixture.name}_orders` }, config);
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('gives each Order the Store, Market and SalesChannel it was placed in', async () => {
            const placed = await readOrderScopes(queryRunner);
            expect(placed.length).toBeGreaterThan(0);
            await clearOrderScopes(queryRunner);

            const result = await migrateOrdersToStores(queryRunner);

            expect(result).toEqual({
                migrated: placed.length,
                withoutMarket: [],
                sellerOrders: await countSellerOrders(queryRunner),
                withoutStore: 0,
            });
            // v3 servers may still create Orders without a Store, until removeLegacyChannelTables()
            expect(await storeIdIsNullable(queryRunner)).toBe(true);
            const migrated = await readOrderScopes(queryRunner);
            expect(migrated).toEqual(placed);
            expect(migrated.map(({ id, ...scope }) => scope)).toMatchSnapshot();
        });

        it('leaves Orders which have a Store and a Market alone', async () => {
            const before = await readOrderScopes(queryRunner);

            expect(await migrateOrdersToStores(queryRunner)).toEqual({
                migrated: 0,
                withoutMarket: [],
                sellerOrders: 0,
                withoutStore: 0,
            });
            expect(await readOrderScopes(queryRunner)).toEqual(before);
        });

        it('makes order.storeId NOT NULL, but not while an Order has no Store', async () => {
            const [order] = await readOrderScopes(queryRunner);
            await clearOrderScopes(
                queryRunner,
                `WHERE ${queryRunner.connection.driver.escape('id')} = ${String(order.id)}`,
            );
            await expect(requireOrderStores(queryRunner)).rejects.toThrow('1 Order(s) have no Store');
            expect(await storeIdIsNullable(queryRunner)).toBe(true);
            // A migration generated now leaves the column nullable
            expect(await storeIdDeclaredNullableForGeneration(queryRunner)).toBe(true);
            // While the v3 tables are there, as during a rolling deployment, a v4 server starts and warns
            const warnings: string[] = [];
            await assertOrderStoresMigrated(queryRunner, { warn: message => warnings.push(message) });
            expect(warnings).toEqual([expect.stringContaining('1 Order(s) have no Store yet')]);

            await migrateOrdersToStores(queryRunner);
            await requireOrderStores(queryRunner);

            expect(await storeIdIsNullable(queryRunner)).toBe(false);
        });
    });
}

/**
 * Whether a migration generated against the database would declare `order.storeId` nullable, as
 * it does while the v3 tables are there.
 */
export async function storeIdDeclaredNullableForGeneration(
    queryRunner: QueryRunner,
): Promise<boolean | undefined> {
    return withPendingOrderStoreColumnNullable(queryRunner.connection, () =>
        Promise.resolve(
            queryRunner.connection.getMetadata('Order').findColumnWithPropertyName('storeId')?.isNullable,
        ),
    );
}

/** Whether `order.storeId` is nullable, as it is until `removeLegacyChannelTables()`. */
export async function storeIdIsNullable(queryRunner: QueryRunner): Promise<boolean | undefined> {
    return (await queryRunner.getTable('order'))?.findColumnByName('storeId')?.isNullable;
}
