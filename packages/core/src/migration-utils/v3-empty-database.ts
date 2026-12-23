import { ROLE_EDITOR_ROLE_CODE } from '@vendure/common/lib/shared-constants';

import { coreEntitiesMap } from '../entity/entities';

import { escTable, MigrationSql } from './migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';

/**
 * The tables with rows which show that a database holds the data of a shop: `channel`, the tables
 * of the core entities, and `extraTables`, which are the table paths of plugin entities. Rows of
 * other plugin tables don't count, as a migration of the project can write them on a new database.
 *
 * `migrateChannelsFromV3()` writes two rows on an empty database: the default CustomerPool, and the
 * RoleEditor Role, which v3 doesn't have. They don't count either: its later steps check again, and
 * on MySQL and MariaDB the rows stay when a step fails and the migration runs again.
 */
async function findTablesWithData(sql: MigrationSql, extraTables: string[]): Promise<string[]> {
    const { queryRunner } = sql;
    const { CustomerPool, Role, ...others } = coreEntitiesMap;
    const coreEntities: unknown[] = [Role, ...Object.values(others)];
    const coreMetadatas = queryRunner.connection.entityMetadatas.filter(m => coreEntities.includes(m.target));
    const corePaths = coreMetadatas.map(m => m.tablePath);
    const rolePath = coreMetadatas.find(m => m.target === Role)?.tablePath;
    const withRows: string[] = [];
    // Entities share a table with single-table inheritance
    for (const tablePath of new Set([sql.qualified('channel'), ...corePaths, ...extraTables])) {
        if (!(await queryRunner.hasTable(tablePath))) {
            continue;
        }
        const condition = tablePath === rolePath ? `WHERE ${sql.esc('code')} <> :roleEditor` : '';
        const query = `SELECT 1 FROM ${escTable(queryRunner, tablePath)} ${condition} LIMIT 1`;
        if (await sql.exists(query, { roleEditor: ROLE_EDITOR_ROLE_CODE })) {
            withRows.push(tablePath);
        }
    }
    return withRows;
}

/**
 * Whether the database has the v3 schema and no data. A baseline migration of the v3 schema leaves
 * such a database, and the migrations of the upgrade run on it when a project builds a new
 * database from its migrations. It has no default Channel, as the server creates that when it
 * starts, and there is nothing to migrate.
 *
 * A database with data and without a default Channel is broken, and is not empty: a single row in a
 * core table, or in one of `extraTables`, is enough.
 *
 * @internal
 */
export async function isEmptyV3Database(sql: MigrationSql, extraTables: string[] = []): Promise<boolean> {
    return !(await findTablesWithData(sql, extraTables)).length;
}

/**
 * Throws when a v3 database has data but no default Channel, before the migration changes anything.
 * Passes on an empty database, see {@link isEmptyV3Database}, and once the v3 `channel` table is
 * gone.
 *
 * @internal
 */
export async function assertDefaultChannelOrEmpty(
    sql: MigrationSql,
    helper: string,
    extraTables: string[] = [],
): Promise<void> {
    if (!(await sql.hasTable('channel'))) {
        return;
    }
    const hasDefaultChannel = await sql.exists(
        `SELECT 1 FROM ${sql.tbl('channel')} WHERE ${sql.esc('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    if (hasDefaultChannel) {
        return;
    }
    const withRows = await findTablesWithData(sql, extraTables);
    if (withRows.length) {
        throw new Error(
            `${helper}: the database has no default Channel (code "${V3_DEFAULT_CHANNEL_CODE}"), but these ` +
                `tables have rows: ${withRows.join(', ')}. This migration changed nothing. Restore the default Channel, ` +
                'or its code when it was renamed. Only a database without any data can be upgraded without one.',
        );
    }
}

/**
 * The Store of the default Channel, which has the Channel's id. `undefined` on an empty v3 database,
 * when `entityTable`, the table path of the plugin entity, has no rows either: there is nothing to migrate.
 */
export async function findDefaultStore(
    sql: MigrationSql,
    helper: string,
    entityTable: string,
): Promise<{ id: string | number; poolId: string | number } | undefined> {
    const e = sql.esc;
    const [defaultStore] = await sql.rows<{ id: string | number; poolId: string | number }>(
        `SELECT s.${e('id')} AS ${e('id')}, s.${e('poolId')} AS ${e('poolId')}
         FROM ${sql.tbl('channel')} c INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} = c.${e('id')}
         WHERE c.${e('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    if (!defaultStore && !(await isEmptyV3Database(sql, [entityTable]))) {
        throw new Error(`${helper}: the default Channel has no Store. Call migrateChannelsToStores() first.`);
    }
    return defaultStore;
}
