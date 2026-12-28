import { QueryRunner } from 'typeorm';

import { MigrationSql } from './migration-sql';

/** The v3 table of the StockLocation assignments, which `stock_location_store` replaces. */
const LEGACY_TABLE = 'stock_location_channels_channel';
const TABLE = 'stock_location_store';

/**
 * @description
 * The result of {@link migrateStockLocationsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface StockLocationStoresMigrationResult {
    /** The number of `stock_location_store` rows written. */
    copied: number;
    /**
     * The number of v3 rows which were not copied because their Channel has no Store, such as the
     * Channel of a Seller.
     */
    skipped: number;
    /**
     * The `stock_location_store` rows which the v3 table does not hold, other than those of a
     * location's owner Store. Each was either made on a v4 server, or removed on a v3 server after
     * the first run. They are kept: remove the ones which a v3 server removed.
     */
    notInLegacyTable: Array<{ stockLocationId: string; storeId: string }>;
}

/**
 * @description
 * v4.0 data migration for the assignments of StockLocations.
 *
 * In v4, a StockLocation serves the Stores it is assigned to, as well as the Store which owns it.
 * Its assignments move from the v3 `stock_location_channels_channel` table to the
 * `stock_location_store` table, whose rows refer to the Store. Each Channel has a Store with the
 * Channel's id, so every row keeps its ids, and the Store-scoped custom field columns are copied
 * with it.
 *
 * Call it after `migrateChannelsToStores()`, which creates the Stores, and before
 * `removeLegacyChannelTables()`, which drops the v3 table. Rows of a Channel without a Store are
 * skipped. It copies only the rows which are not in the new table yet, so it can be run again.
 *
 * It never deletes a row: during a rolling deployment, v4 servers write `stock_location_store`
 * directly, so a row which the v3 table lacks need not have been removed. Such rows are listed in
 * `notInLegacyTable`.
 *
 * @example
 * ```ts
 * import { migrateChannelsToStores, migrateStockLocationsToStores } from '\@vendure/core/upgrade';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *         await migrateStockLocationsToStores(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateStockLocationsToStores(
    queryRunner: QueryRunner,
): Promise<StockLocationStoresMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    if (!(await sql.hasTable(LEGACY_TABLE)) || !(await sql.hasTable(TABLE))) {
        return { copied: 0, skipped: 0, notInLegacyTable: [] };
    }
    const { esc, tbl } = sql;
    const legacyColumns = new Set(await sql.columns(LEGACY_TABLE));
    // The key columns, then any other column both tables have: the Store-scoped custom fields
    const shared = (await sql.columns(TABLE)).filter(
        name => !['stockLocationId', 'storeId', 'enabled'].includes(name) && legacyColumns.has(name),
    );
    const insertColumns = ['stockLocationId', 'storeId', ...shared].map(esc).join(', ');
    const selectColumns = [
        `l.${esc('stockLocationId')}`,
        `l.${esc('channelId')}`,
        ...shared.map(c => `l.${esc(c)}`),
    ].join(', ');
    const hasStore = `EXISTS (SELECT 1 FROM ${tbl('store')} s WHERE s.${esc('id')} = l.${esc('channelId')})`;
    const copied = await sql.run(
        `INSERT INTO ${tbl(TABLE)} (${insertColumns})
         SELECT ${selectColumns} FROM ${tbl(LEGACY_TABLE)} l
         WHERE ${hasStore}
         AND NOT EXISTS (
             SELECT 1 FROM ${tbl(TABLE)} t
             WHERE t.${esc('stockLocationId')} = l.${esc('stockLocationId')}
             AND t.${esc('storeId')} = l.${esc('channelId')}
         )`,
    );
    const [{ count }] = await sql.rows<{ count: string | number }>(
        `SELECT COUNT(*) AS ${esc('count')} FROM ${tbl(LEGACY_TABLE)} l WHERE NOT ${hasStore}`,
    );
    const notInLegacyTable = await sql.rows<{ stockLocationId: string | number; storeId: string | number }>(
        `SELECT t.${esc('stockLocationId')}, t.${esc('storeId')} FROM ${tbl(TABLE)} t
         WHERE NOT EXISTS (
             SELECT 1 FROM ${tbl(LEGACY_TABLE)} l
             WHERE l.${esc('stockLocationId')} = t.${esc('stockLocationId')}
             AND l.${esc('channelId')} = t.${esc('storeId')}
         )
         AND NOT EXISTS (
             SELECT 1 FROM ${tbl('stock_location')} s
             WHERE s.${esc('id')} = t.${esc('stockLocationId')} AND s.${esc('ownerStoreId')} = t.${esc('storeId')}
         )
         ORDER BY t.${esc('stockLocationId')}, t.${esc('storeId')}`,
    );
    return {
        copied,
        skipped: Number(count),
        notInLegacyTable: notInLegacyTable.map(row => ({
            stockLocationId: String(row.stockLocationId),
            storeId: String(row.storeId),
        })),
    };
}
