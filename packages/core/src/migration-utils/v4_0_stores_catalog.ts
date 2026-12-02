/* eslint-disable no-console */
import { QueryRunner } from 'typeorm';

import { escTable, qualifiedTableName } from './v4_0_role_assignments';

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
}

interface CatalogAssignmentTable {
    /** The table of the Store assignment entity, e.g. `product_store` */
    table: string;
    /** The v3 junction table of the entity's `channels` relation */
    legacyTable: string;
    entityIdColumn: string;
}

const catalogAssignmentTables: CatalogAssignmentTable[] = [
    { table: 'product_store', legacyTable: 'product_channels_channel', entityIdColumn: 'productId' },
    { table: 'collection_store', legacyTable: 'collection_channels_channel', entityIdColumn: 'collectionId' },
];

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
 * leaves the v3 tables in place for v3 servers, and can be run again. Rows of a Channel which has
 * no Store are skipped.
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
    const [products, collections] = [
        await copyLegacyRows(queryRunner, catalogAssignmentTables[0]),
        await copyLegacyRows(queryRunner, catalogAssignmentTables[1]),
    ];
    console.log(
        `[v4 stores] Copied ${products} Product and ${collections} Collection assignment(s) to their Stores.`,
    );
    return { products, collections };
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
    const pending: string[] = [];
    for (const table of catalogAssignmentTables) {
        if (await needsCopy(queryRunner, table)) {
            pending.push(qualifiedTableName(queryRunner, table.legacyTable));
        }
    }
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
    return queryRunner.connection.transaction(manager =>
        migrateCatalogAssignmentsToStores(manager.queryRunner ?? queryRunner),
    );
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
    entity: 'product' | 'collection',
): Promise<{ table: string; scopeIdColumn: 'channelId' | 'storeId' }> {
    const config = catalogAssignmentTables[entity === 'product' ? 0 : 1];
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

async function copyLegacyRows(queryRunner: QueryRunner, config: CatalogAssignmentTable): Promise<number> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (!(await queryRunner.hasTable(legacyTable))) {
        return 0;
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
         AND NOT EXISTS (
             SELECT 1 FROM ${target} t
             WHERE t.${entityId} = l.${entityId} AND t.${esc('storeId')} = l.${esc('channelId')}
         )`,
    );
    return (await countRows(queryRunner, target)) - before;
}

async function countRows(queryRunner: QueryRunner, escapedTable: string): Promise<number> {
    const rows: Array<{ count: string | number }> = await queryRunner.query(
        `SELECT COUNT(*) AS ${queryRunner.connection.driver.escape('count')} FROM ${escapedTable}`,
    );
    return Number(rows[0].count);
}
