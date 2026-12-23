import { MigrationSql } from './migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { isEmptyV3Database } from './v3-empty-database';

// Not in plugin-entity-channels.ts: the upgrade previews import that file, and cannot import the
// entities which isEmptyV3Database() reads.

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
