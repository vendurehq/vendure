import { ID } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { MigrationSql, withSqliteForeignKeysOff } from './migration-sql';
import { SELLER_CHANNEL_TABLE } from './seller-channel-record';
import { findTableReferences, lastSegment } from './table-references';

/**
 * @description
 * A v3 Channel table which {@link removeLegacyChannelTables} did not drop, and why.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface KeptLegacyChannelTable {
    table: string;
    /**
     * - `mapped`: an entity of the connection still maps the table.
     * - `unmigrated`: the join table of a plugin entity which the `entities` mapping does not name,
     *   so `migrateChannelsFromV3` may not have migrated its rows.
     * - `referenced`: other tables, listed in `referencedBy`, still have foreign keys to it.
     * - `withoutStore`: the join table of a StoreRecord plugin entity whose rows do not all have a
     *   Store. It says which Channels those rows were in.
     * - `skipped`: the join table of a plugin entity which the `entities` mapping skips (`'Skip'`).
     *   Its rows are kept as they are, but its foreign key to `channel` is dropped, so that
     *   `channel` can be dropped. Its `channelId` values then name Channels which no longer exist.
     */
    reason: 'mapped' | 'unmigrated' | 'referenced' | 'withoutStore' | 'skipped';
    referencedBy?: string[];
}

/**
 * @description
 * What {@link removeLegacyChannelTables} did with the v3 `channel` table, the v3 `channels` join
 * tables and the `v4_seller_channel` record of the Seller detection.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface LegacyChannelTableDropResult {
    dropped: string[];
    kept: KeptLegacyChannelTable[];
}

/** @internal */
export interface LegacyChannelTableDropOptions {
    log: { info: (message: string) => void; warn: (message: string) => void };
    /**
     * The v3 join tables, without the prefix, of the plugin entities which
     * `migrateChannelsFromV3` migrated. They are dropped with those of the core entities.
     */
    pluginJoinTables?: string[];
    /**
     * The join tables of `pluginJoinTables` to keep, as rows of their StoreRecord entity have no
     * Store yet.
     */
    withoutStoreJoinTables?: string[];
    /**
     * The v3 join tables, without the prefix, of the plugin entities which the mapping skips. They
     * are kept with their rows, without their foreign key to `channel`.
     */
    skippedJoinTables?: string[];
    /**
     * Whether an entity of the connection maps the table, which is then kept. By default from the
     * metadata of the connection.
     */
    isMapped?: (tableName: string) => boolean;
}

const CHANNEL_TABLE = 'channel';
const JOIN_TABLE_SUFFIX = '_channels_channel';

/**
 * The v3 join tables of the `channels` relations of the core entities, which the migration copies.
 * A spec checks that every such table which the core code names is listed.
 *
 * @internal
 */
export const CORE_JOIN_TABLES = [
    'api_key',
    'asset',
    'collection',
    'customer',
    'facet',
    'facet_value',
    'order',
    'payment_method',
    'product',
    'product_option',
    'product_option_group',
    'product_variant',
    'promotion',
    'role',
    'shipping_method',
    'stock_location',
].map(entity => `${entity}${JOIN_TABLE_SUFFIX}`);

/**
 * Drops what is left of the v3 Channels once {@link migrateChannelsFromV3} has migrated them:
 * the v3 `channels` join tables of the core entities and of the migrated plugin entities, then
 * the `v4_seller_channel` record and the `channel` table.
 *
 * A table which an entity of the connection still maps is kept, and so is the join table of a
 * plugin entity which was not migrated, and `channel` while another table has a foreign key to it.
 * Each kept table is in the result, and logged. Before it drops anything, it checks that the
 * migration has run: the Seller detection reads `channel.sellerId`, and every Channel needs its
 * Store, unless it became a pure Seller.
 *
 * @internal
 */
export async function dropLegacyChannelTables(
    queryRunner: QueryRunner,
    options: LegacyChannelTableDropOptions,
): Promise<LegacyChannelTableDropResult> {
    const sql = new MigrationSql(queryRunner);
    const result: LegacyChannelTableDropResult = { dropped: [], kept: [] };
    if (!(await sql.hasTable(CHANNEL_TABLE))) {
        return result;
    }
    const isMapped = options.isMapped ?? mappedBy(queryRunner);
    // The tables of the current database or schema only: on MySQL and MariaDB, getTables() would
    // also list those of the other databases on the server
    const referencing = [
        ...new Set(
            (await findTableReferences(sql, [CHANNEL_TABLE], { foreignKeysOnly: true })).map(reference =>
                unprefixedName(sql, reference.table),
            ),
        ),
    ]
        .filter(table => table !== CHANNEL_TABLE)
        .sort((a, b) => a.localeCompare(b));
    const migrated = new Set([...CORE_JOIN_TABLES, ...(options.pluginJoinTables ?? [])]);
    const toDrop: string[] = [];
    const skippedJoinTables = new Set(options.skippedJoinTables ?? []);
    const joinTables = referencing.filter(
        name => name.endsWith(JOIN_TABLE_SUFFIX) || migrated.has(name) || skippedJoinTables.has(name),
    );
    for (const table of joinTables) {
        if (isMapped(table)) {
            result.kept.push({ table, reason: 'mapped' });
        } else if (options.withoutStoreJoinTables?.includes(table)) {
            result.kept.push({ table, reason: 'withoutStore' });
        } else if (skippedJoinTables.has(table)) {
            result.kept.push({ table, reason: 'skipped' });
        } else if (!migrated.has(table)) {
            result.kept.push({ table, reason: 'unmigrated' });
        } else {
            toDrop.push(table);
        }
    }
    const skipped = result.kept.filter(k => k.reason === 'skipped').map(k => k.table);
    const referencedBy = referencing.filter(table => !toDrop.includes(table) && !skipped.includes(table));
    if (isMapped(CHANNEL_TABLE)) {
        result.kept.push({ table: CHANNEL_TABLE, reason: 'mapped' });
    } else if (referencedBy.length) {
        result.kept.push({ table: CHANNEL_TABLE, reason: 'referenced', referencedBy });
    }
    const dropChannel = !result.kept.some(k => k.table === CHANNEL_TABLE);
    if (toDrop.length || skipped.length || dropChannel) {
        await assertChannelsMigrated(sql);
    }
    for (const table of skipped) {
        await dropForeignKeysToChannel(sql, table);
    }
    for (const table of toDrop) {
        await queryRunner.dropTable(sql.qualified(table));
        result.dropped.push(table);
    }
    if (dropChannel) {
        // The record names Channels, and the runtime reads it while Channel exists
        if (await sql.hasTable(SELLER_CHANNEL_TABLE)) {
            await queryRunner.dropTable(sql.qualified(SELLER_CHANNEL_TABLE));
            result.dropped.push(SELLER_CHANNEL_TABLE);
        }
        await queryRunner.dropTable(sql.qualified(CHANNEL_TABLE));
        result.dropped.push(CHANNEL_TABLE);
    }
    if (result.dropped.length) {
        options.log.info(`Dropped the v3 Channel tables: ${result.dropped.join(', ')}.`);
    }
    for (const kept of result.kept) {
        options.log.warn(
            kept.reason === 'mapped'
                ? `Kept the v3 table ${kept.table}: an entity of the connection still maps it.`
                : kept.reason === 'unmigrated'
                  ? `Kept the v3 table ${kept.table}: no plugin entity of the entity mapping ` +
                    '(vendure-v4-entities.json) has it as its join table, so its rows may not have been migrated. ' +
                    'Add the entity to the mapping and run migrateChannelsFromV3() again, or drop the table, ' +
                    'then call removeLegacyChannelTables() again.'
                  : kept.reason === 'skipped'
                    ? `Kept the v3 table ${kept.table}: the entity mapping skips its plugin entity, so its rows ` +
                      'were not migrated. Its foreign key to the channel table was dropped, so its channelId ' +
                      'values name Channels which no longer exist. Drop the table once its rows are not needed.'
                    : kept.reason === 'withoutStore'
                      ? `Kept the v3 table ${kept.table}: rows of its StoreRecord entity have no Store, and it ` +
                        'says which Channels they were in. Give each row its Store, then call ' +
                        'removeLegacyChannelTables() again.'
                      : `Kept the v3 table ${kept.table}: ${(kept.referencedBy ?? []).join(', ')} still ` +
                        'refer to it. Migrate or drop those, then call removeLegacyChannelTables() again.',
        );
    }
    return result;
}

/**
 * Drops the foreign keys of a table to `channel`, and keeps the table and its rows. SQLite drops
 * a foreign key by rebuilding the table, with its foreign keys off, as for a column change.
 */
async function dropForeignKeysToChannel(sql: MigrationSql, table: string): Promise<void> {
    const { queryRunner } = sql;
    const channel = lastSegment(sql.qualified(CHANNEL_TABLE));
    const tableSchema = await queryRunner.getTable(sql.qualified(table));
    const foreignKeys = (tableSchema?.foreignKeys ?? []).filter(
        fk => lastSegment(fk.referencedTableName) === channel,
    );
    if (tableSchema && foreignKeys.length) {
        await withSqliteForeignKeysOff(queryRunner, () =>
            queryRunner.dropForeignKeys(tableSchema, foreignKeys),
        );
    }
}

/**
 * Refuses to drop `channel` before {@link migrateChannelsFromV3} has run: every Channel must have
 * its Store, unless it became a pure Seller, which the Seller detection records in
 * `v4_seller_channel`. A database without that table, such as one migrated before the table
 * existed, passes when it has Channels and every Channel has a Store.
 *
 * @internal
 */
export async function assertChannelsMigrated(sql: MigrationSql): Promise<void> {
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('store'))) {
        throw new Error(
            'removeLegacyChannelTables: the Channels have not been migrated. Call migrateChannelsFromV3() ' +
                'first: its Seller detection reads the Seller of each Channel from the channel table.',
        );
    }
    const hasSellerChannels = await sql.hasTable(SELLER_CHANNEL_TABLE);
    // Without Channels, only the record shows that the migration ran, on an empty database
    if (!hasSellerChannels && !(await sql.exists(`SELECT 1 FROM ${tbl(CHANNEL_TABLE)} LIMIT 1`))) {
        throw new Error(
            'removeLegacyChannelTables: the database has no Channels, and nothing shows that they were ' +
                'migrated. Call migrateChannelsFromV3() first.',
        );
    }
    const notPureSeller = hasSellerChannels
        ? `AND NOT EXISTS (SELECT 1 FROM ${tbl(SELLER_CHANNEL_TABLE)} r
             WHERE r.${esc('channelId')} = c.${esc('id')} AND r.${esc('kind')} = 'seller')`
        : '';
    const withoutStore = await sql.rows<{ id: ID; code: string }>(
        `SELECT c.${esc('id')} AS ${esc('id')}, c.${esc('code')} AS ${esc('code')} FROM ${tbl(CHANNEL_TABLE)} c
         WHERE NOT EXISTS (SELECT 1 FROM ${tbl('store')} s WHERE s.${esc('id')} = c.${esc('id')})
         ${notPureSeller}`,
    );
    if (withoutStore.length) {
        const channels = withoutStore.map(c => `"${c.code}"`).join(', ');
        throw new Error(
            hasSellerChannels
                ? `removeLegacyChannelTables: the Channel(s) ${channels} have no Store. A v3 server may ` +
                      'have created them after the migration: call migrateChannelsFromV3() again, with ' +
                      'verify: false, before removing the v3 tables.'
                : `removeLegacyChannelTables: the Channel(s) ${channels} have no Store, and the Seller ` +
                      'detection has not recorded which Channels became Sellers: call ' +
                      'migrateChannelsFromV3() again before removing the v3 tables.',
        );
    }
}

/** Whether an entity of the connection maps the table, by its name without the prefix. */
function mappedBy(queryRunner: QueryRunner): (tableName: string) => boolean {
    const sql = new MigrationSql(queryRunner);
    const mapped = new Set(
        queryRunner.connection.entityMetadatas.map(metadata => lastSegment(metadata.tablePath)),
    );
    return tableName => mapped.has(lastSegment(sql.qualified(tableName)));
}

function unprefixedName(sql: MigrationSql, name: string): string {
    const prefix = sql.queryRunner.connection.options.entityPrefix ?? '';
    const table = lastSegment(name);
    return prefix && table.startsWith(prefix) ? table.slice(prefix.length) : table;
}
