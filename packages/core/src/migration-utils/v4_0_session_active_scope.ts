import { QueryRunner } from 'typeorm';

import { MigrationSql } from './migration-sql';

/**
 * @description
 * The result of {@link migrateSessionActiveScope}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface SessionActiveScopeMigrationResult {
    /** Sessions whose active Store, Market and SalesChannel were set from their active Channel. */
    updated: number;
}

/**
 * @description
 * Sets `session.activeStoreId`, `activeMarketId` and `activeSalesChannelId` from
 * `session.activeChannelId`. The Store of a Channel has the Channel's id, and the Market and the
 * SalesChannel are the Store's defaults. {@link migrateChannelsFromV3} calls it after writing the
 * Stores. Call it on its own only when the three columns are added by a later migration.
 *
 * A session whose active Channel has no Store is left unchanged, and gets its scope on its next
 * request. Idempotent: a session which already has an active Store is not changed.
 *
 * @example
 * ```ts
 * import { migrateSessionActiveScope } from '\@vendure/core/upgrade';
 *
 * export class V4SessionScope1700000000000 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ...the generated statements which add the columns...
 *         await migrateSessionActiveScope(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateSessionActiveScope(
    queryRunner: QueryRunner,
): Promise<SessionActiveScopeMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('session')) || !(await sql.hasTable('store'))) {
        return { updated: 0 };
    }
    const sessionColumns = await sql.columns('session');
    const storeColumns = await sql.columns('store');
    const required = ['activeChannelId', 'activeStoreId', 'activeMarketId', 'activeSalesChannelId'];
    if (
        required.some(column => !sessionColumns.includes(column)) ||
        !storeColumns.includes('defaultMarketId') ||
        !storeColumns.includes('defaultSalesChannelId')
    ) {
        return { updated: 0 };
    }

    const session = tbl('session');
    const store = tbl('store');
    const activeChannelId = `${session}.${esc('activeChannelId')}`;
    const storeDefault = (column: string) =>
        `(SELECT ${esc(column)} FROM ${store} WHERE ${store}.${esc('id')} = ${activeChannelId})`;
    const updated = await sql.run(
        `UPDATE ${session}
         SET ${esc('activeStoreId')} = ${activeChannelId},
             ${esc('activeMarketId')} = ${storeDefault('defaultMarketId')},
             ${esc('activeSalesChannelId')} = ${storeDefault('defaultSalesChannelId')}
         WHERE ${activeChannelId} IS NOT NULL
           AND ${esc('activeStoreId')} IS NULL
           AND ${activeChannelId} IN (SELECT ${esc('id')} FROM ${store})`,
    );
    return { updated };
}
