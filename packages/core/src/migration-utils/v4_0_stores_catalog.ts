/* eslint-disable no-console */
import { QueryRunner } from 'typeorm';

import { isWriteConflict } from '../service/helpers/store-mirror/store-mirror';

import { escTable, qualifiedTableName } from './v4_0_role_assignments';
import { migrateChannelsToStores } from './v4_0_stores_mirror';

/**
 * @description
 * The result of {@link migrateCatalogAssignmentsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface CatalogAssignmentsMigrationResult {
    /** The number of `product_store` rows written. */
    products: number;
    /** The number of `collection_store` rows written. */
    collections: number;
    /**
     * The number of v3 rows which were not copied because their Channel has no Store, such as one
     * which a v3 server created after `migrateChannelsToStores()` ran.
     */
    skipped: number;
    /** The ids of the Channels whose rows were skipped. */
    skippedChannelIds: string[];
}

type CatalogEntity = 'product' | 'collection';

interface CatalogAssignmentTable {
    /** The table of the Store assignment entity, e.g. `product_store` */
    table: string;
    /** The v3 junction table of the entity's `channels` relation */
    legacyTable: string;
    entityIdColumn: string;
}

const catalogAssignmentTables: Record<CatalogEntity, CatalogAssignmentTable> = {
    product: { table: 'product_store', legacyTable: 'product_channels_channel', entityIdColumn: 'productId' },
    collection: {
        table: 'collection_store',
        legacyTable: 'collection_channels_channel',
        entityIdColumn: 'collectionId',
    },
};

const catalogEntities: CatalogEntity[] = ['product', 'collection'];

/**
 * @description
 * v4.0 data migration for the assignments of Products and Collections.
 *
 * In v4, Products and Collections are assigned to Stores rather than Channels. Their assignments
 * move from the v3 `product_channels_channel` and `collection_channels_channel` tables to the
 * `product_store` and `collection_store` tables, whose rows refer to the Store. Each Channel has
 * a Store with the Channel's id, so every row keeps its ids.
 *
 * This helper copies the rows which are not in the new tables yet, with any other column that
 * both tables have. It needs the Stores, so call it after {@link migrateChannelsToStores}. It
 * leaves the v3 tables in place for v3 servers, and can be run again. A second run copies every
 * row which the v4 tables lack, so it also restores the assignments which v4 servers removed in
 * between. Rows of a Channel which has no Store are skipped: they are counted in the result and
 * logged with the Channel ids. Run `migrateChannelsToStores()` and then this helper again to copy
 * them, before v4 servers change any assignments.
 *
 * Once no v3 server is running, drop the v3 tables with {@link removeLegacyCatalogAssignmentTables}.
 *
 * @example
 * ```ts
 * import { migrateCatalogAssignmentsToStores, migrateChannelsToStores } from '\@vendure/core';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *         await migrateCatalogAssignmentsToStores(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateCatalogAssignmentsToStores(
    queryRunner: QueryRunner,
): Promise<CatalogAssignmentsMigrationResult> {
    const products = await copyLegacyRows(queryRunner, catalogAssignmentTables.product);
    const collections = await copyLegacyRows(queryRunner, catalogAssignmentTables.collection);
    const skippedRows = [
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
    ];
    const skipped = skippedRows.reduce((total, row) => total + row.count, 0);
    const skippedChannelIds = Array.from(new Set(skippedRows.map(row => row.channelId))).sort();
    console.log(
        `[v4 stores] Copied ${products.copied} Product and ${collections.copied} Collection assignment(s) to their Stores.`,
    );
    if (skipped) {
        console.log(
            `[v4 stores] Skipped ${skipped} assignment(s) of Channel(s) ${skippedChannelIds.join(', ')}, which ` +
                'have no Store. Run migrateChannelsToStores() and then migrateCatalogAssignmentsToStores() ' +
                'again to copy them.',
        );
    }
    return { products: products.copied, collections: collections.copied, skipped, skippedChannelIds };
}

/**
 * @description
 * The result of {@link removeLegacyCatalogAssignmentTables}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface LegacyCatalogAssignmentRemovalResult {
    /** The number of `product_store` rows written, for Channels which had no Store before. */
    products: number;
    /** The number of `collection_store` rows written, for Channels which had no Store before. */
    collections: number;
    /**
     * The assignments which the v3 tables held and the v4 tables do not, and which were not
     * copied. Each was either removed on a v4 server, or made on a v3 server after the upgrade.
     */
    notApplied: Array<{ entity: 'Product' | 'Collection'; entityId: string; channelId: string }>;
}

/**
 * @description
 * Drops the v3 `product_channels_channel` and `collection_channels_channel` tables, once no v3
 * server or worker is running. Call it from a migration after the upgrade: in the v4 migration
 * itself if every v3 server was stopped first, or in a later one after a rolling deployment.
 *
 * Before it drops the tables, it brings over what it can tell was made on v3 servers since
 * {@link migrateCatalogAssignmentsToStores} ran:
 *
 * - The assignments to Channels which had no Store until now, such as one that a v3 server
 *   created. It writes their Stores with {@link migrateChannelsToStores} and copies their rows. A
 *   v4 server can't have assigned anything to such a Channel, nor removed anything from it, so
 *   their rows are new.
 * - Any other assignment which the v3 tables hold and the v4 tables do not was either removed on
 *   a v4 server, or made on a v3 server after the upgrade. The helper cannot tell which, so it
 *   does not copy it. It lists these as "not applied" in its result and its log. Assign the ones
 *   still needed again with `assignProductsToChannel` or `assignCollectionsToChannel`.
 *
 * It refuses to drop the tables while any row of a Channel without a Store is left, so that no
 * assignment is lost.
 *
 * @example
 * ```ts
 * import { removeLegacyCatalogAssignmentTables } from '\@vendure/core';
 *
 * export class RemoveLegacyTables implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await removeLegacyCatalogAssignmentTables(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function removeLegacyCatalogAssignmentTables(
    queryRunner: QueryRunner,
): Promise<LegacyCatalogAssignmentRemovalResult> {
    const channelsWithoutStore = Array.from(
        new Set(
            [
                ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
                ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
            ].map(row => row.channelId),
        ),
    );
    if (channelsWithoutStore.length) {
        await migrateChannelsToStores(queryRunner);
    }
    const products = await copyLegacyRows(queryRunner, catalogAssignmentTables.product, channelsWithoutStore);
    const collections = await copyLegacyRows(
        queryRunner,
        catalogAssignmentTables.collection,
        channelsWithoutStore,
    );
    const stillWithoutStore = [
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
    ];
    if (stillWithoutStore.length) {
        const count = stillWithoutStore.reduce((total, row) => total + row.count, 0);
        const channelIds = Array.from(new Set(stillWithoutStore.map(row => row.channelId))).sort();
        throw new Error(
            `[v4 stores] ${count} Product or Collection assignment(s) of Channel(s) ` +
                `${channelIds.join(', ')} could not be copied, because their Channel has no Store. The v3 ` +
                'tables were not dropped. Delete those rows, or fix the Channels and run ' +
                'migrateChannelsToStores() again.',
        );
    }
    const notApplied: LegacyCatalogAssignmentRemovalResult['notApplied'] = [
        ...(await findMissingRows(queryRunner, catalogAssignmentTables.product)).map(row => ({
            entity: 'Product' as const,
            ...row,
        })),
        ...(await findMissingRows(queryRunner, catalogAssignmentTables.collection)).map(row => ({
            entity: 'Collection' as const,
            ...row,
        })),
    ];
    const dropped: string[] = [];
    for (const entity of catalogEntities) {
        const legacyTable = qualifiedTableName(queryRunner, catalogAssignmentTables[entity].legacyTable);
        if (await queryRunner.hasTable(legacyTable)) {
            await queryRunner.dropTable(legacyTable);
            dropped.push(legacyTable);
        }
    }
    console.log(
        `[v4 stores] Copied ${products.copied} Product and ${collections.copied} Collection assignment(s) of ` +
            `Channels which had no Store. Dropped ${dropped.length ? dropped.join(' and ') : 'no tables'}.`,
    );
    if (notApplied.length) {
        console.log(
            `[v4 stores] Not applied: ${notApplied.length} assignment(s) which the v3 tables held and the v4 ` +
                'tables do not. Each was either removed on a v4 server or made on a v3 server after the ' +
                'upgrade. Assign the ones still needed again:\n' +
                notApplied.map(a => `  ${a.entity} ${a.entityId} in Channel ${a.channelId}`).join('\n'),
        );
    }
    return { products: products.copied, collections: collections.copied, notApplied };
}

/**
 * @description
 * Returns the v3 Product and Collection assignment tables which still exist.
 *
 * @internal
 */
export async function findLegacyCatalogAssignmentTables(queryRunner: QueryRunner): Promise<string[]> {
    const found: string[] = [];
    for (const entity of catalogEntities) {
        const legacyTable = qualifiedTableName(queryRunner, catalogAssignmentTables[entity].legacyTable);
        if (await queryRunner.hasTable(legacyTable)) {
            found.push(legacyTable);
        }
    }
    return found;
}

/**
 * Checks that the Product and Collection assignments of a v3 database have been copied to their
 * Stores. A v3 table with rows next to an empty v4 table means that the helper has not run.
 * Without `synchronize` that is an error which names the helper, since the copy belongs in the
 * reviewed v4 migration. With `synchronize` there is no migration to call it from, so it runs here.
 *
 * Call it after the Store mirror is in sync: the copied rows refer to the Stores.
 *
 * @internal
 */
export async function ensureCatalogAssignmentsMigrated(
    queryRunner: QueryRunner,
    options: { synchronize: boolean },
): Promise<CatalogAssignmentsMigrationResult | undefined> {
    const pending = await findPendingLegacyTables(queryRunner);
    if (!pending.length) {
        return;
    }
    if (!options.synchronize) {
        throw new Error(
            `The assignments in ${pending.join(' and ')} have not been copied to their Stores. Call ` +
                'migrateCatalogAssignmentsToStores() from a migration, after migrateChannelsToStores(). See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#product-and-collection-assignments',
        );
    }
    // The server and the worker bootstrap at the same time. The process which copies second fails
    // on a duplicate key, or on MySQL and MariaDB is picked as a deadlock victim, possibly before
    // the other has committed. It then checks again, and copies again if rows are still missing.
    const maxAttempts = 3;
    for (let attempt = 1; ; attempt++) {
        await queryRunner.startTransaction();
        try {
            const result = await migrateCatalogAssignmentsToStores(queryRunner);
            await queryRunner.commitTransaction();
            return result;
        } catch (e: unknown) {
            await queryRunner.rollbackTransaction();
            if (!(await findPendingLegacyTables(queryRunner)).length) {
                return;
            }
            if (!isWriteConflict(e) || attempt >= maxAttempts) {
                throw e;
            }
        }
    }
}

async function findPendingLegacyTables(queryRunner: QueryRunner): Promise<string[]> {
    const pending: string[] = [];
    for (const entity of catalogEntities) {
        const config = catalogAssignmentTables[entity];
        if (await needsCopy(queryRunner, config)) {
            pending.push(qualifiedTableName(queryRunner, config.legacyTable));
        }
    }
    return pending;
}

/**
 * @description
 * Returns the table, and the column holding the Channel or Store id, which hold the assignments of
 * Products or Collections: the v4 table once it has rows, otherwise the v3 table if the database
 * still has it. For helpers which read the assignments of a database being migrated.
 *
 * @internal
 */
export async function findCatalogAssignmentTable(
    queryRunner: QueryRunner,
    entity: CatalogEntity,
): Promise<{ table: string; scopeIdColumn: 'channelId' | 'storeId' }> {
    const config = catalogAssignmentTables[entity];
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (
        (await queryRunner.hasTable(legacyTable)) &&
        (!(await queryRunner.hasTable(table)) || !(await hasRows(queryRunner, table)))
    ) {
        return { table: legacyTable, scopeIdColumn: 'channelId' };
    }
    return { table, scopeIdColumn: 'storeId' };
}

async function needsCopy(queryRunner: QueryRunner, config: CatalogAssignmentTable): Promise<boolean> {
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    return (
        (await queryRunner.hasTable(legacyTable)) &&
        (await queryRunner.hasTable(table)) &&
        !(await hasRows(queryRunner, table)) &&
        (await hasRows(queryRunner, legacyTable))
    );
}

async function hasRows(queryRunner: QueryRunner, table: string): Promise<boolean> {
    const rows: unknown[] = await queryRunner.query(`SELECT 1 FROM ${escTable(queryRunner, table)} LIMIT 1`);
    return rows.length > 0;
}

/**
 * Copies the v3 rows which are missing from the v4 table, of every Channel which has a Store, or
 * only of the given Channels.
 */
async function copyLegacyRows(
    queryRunner: QueryRunner,
    config: CatalogAssignmentTable,
    onlyChannelIds?: string[],
): Promise<{ copied: number }> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (!(await queryRunner.hasTable(legacyTable)) || onlyChannelIds?.length === 0) {
        return { copied: 0 };
    }
    const legacyColumns = new Set((await queryRunner.getTable(legacyTable))?.columns.map(c => c.name));
    // The key columns, then any other column both tables have, such as `enabled` and custom fields
    const copied = ((await queryRunner.getTable(table))?.columns ?? [])
        .map(c => c.name)
        .filter(name => name !== 'storeId' && name !== config.entityIdColumn && legacyColumns.has(name));
    const target = escTable(queryRunner, table);
    const source = escTable(queryRunner, legacyTable);
    const store = escTable(queryRunner, qualifiedTableName(queryRunner, 'store'));
    const entityId = esc(config.entityIdColumn);
    const insertColumns = [entityId, esc('storeId'), ...copied.map(esc)].join(', ');
    const selectColumns = [`l.${entityId}`, `l.${esc('channelId')}`, ...copied.map(c => `l.${esc(c)}`)].join(
        ', ',
    );
    const before = await countRows(queryRunner, target);
    await queryRunner.query(
        `INSERT INTO ${target} (${insertColumns})
         SELECT ${selectColumns} FROM ${source} l
         WHERE EXISTS (SELECT 1 FROM ${store} s WHERE s.${esc('id')} = l.${esc('channelId')})
         ${onlyChannelIds ? `AND l.${esc('channelId')} IN (${onlyChannelIds.map(idLiteral).join(', ')})` : ''}
         AND NOT EXISTS (
             SELECT 1 FROM ${target} t
             WHERE t.${entityId} = l.${entityId} AND t.${esc('storeId')} = l.${esc('channelId')}
         )`,
    );
    return { copied: (await countRows(queryRunner, target)) - before };
}

/**
 * The v3 rows of Channels without a Store, which the copy skips, counted per Channel.
 */
async function findRowsWithoutStore(
    queryRunner: QueryRunner,
    config: CatalogAssignmentTable,
): Promise<Array<{ channelId: string; count: number }>> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (!(await queryRunner.hasTable(legacyTable))) {
        return [];
    }
    const store = escTable(queryRunner, qualifiedTableName(queryRunner, 'store'));
    const rows: Array<{ channelId: string | number; count: string | number }> = await queryRunner.query(
        `SELECT l.${esc('channelId')} AS ${esc('channelId')}, COUNT(*) AS ${esc('count')}
         FROM ${escTable(queryRunner, legacyTable)} l
         WHERE NOT EXISTS (SELECT 1 FROM ${store} s WHERE s.${esc('id')} = l.${esc('channelId')})
         GROUP BY l.${esc('channelId')}`,
    );
    return rows.map(row => ({ channelId: String(row.channelId), count: Number(row.count) }));
}

/**
 * The v3 rows which the v4 table does not have.
 */
async function findMissingRows(
    queryRunner: QueryRunner,
    config: CatalogAssignmentTable,
): Promise<Array<{ entityId: string; channelId: string }>> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (!(await queryRunner.hasTable(legacyTable))) {
        return [];
    }
    const target = escTable(queryRunner, qualifiedTableName(queryRunner, config.table));
    const entityId = esc(config.entityIdColumn);
    const rows: Array<{ entityId: string | number; channelId: string | number }> = await queryRunner.query(
        `SELECT l.${entityId} AS ${esc('entityId')}, l.${esc('channelId')} AS ${esc('channelId')}
         FROM ${escTable(queryRunner, legacyTable)} l
         WHERE NOT EXISTS (
             SELECT 1 FROM ${target} t
             WHERE t.${entityId} = l.${entityId} AND t.${esc('storeId')} = l.${esc('channelId')}
         )
         ORDER BY l.${esc('channelId')}, l.${entityId}`,
    );
    return rows.map(row => ({ entityId: String(row.entityId), channelId: String(row.channelId) }));
}

/** A Channel id read from the database, as an SQL literal. */
function idLiteral(id: string): string {
    return `'${id.replace(/'/g, "''")}'`;
}

async function countRows(queryRunner: QueryRunner, escapedTable: string): Promise<number> {
    const rows: Array<{ count: string | number }> = await queryRunner.query(
        `SELECT COUNT(*) AS ${queryRunner.connection.driver.escape('count')} FROM ${escapedTable}`,
    );
    return Number(rows[0].count);
}
