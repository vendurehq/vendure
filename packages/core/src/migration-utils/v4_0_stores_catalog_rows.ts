import { QueryResult, QueryRunner } from 'typeorm';

import {
    PURE_SELLER_KIND,
    SELLER_CHANNEL_TABLE,
} from '../service/helpers/store-mirror/seller-channel-record';

import { escTable, MigrationSql, qualifiedTableName } from './migration-sql';
import {
    hasRecordedStoreCatalogMigration,
    LEGACY_VARIANT_TABLE,
    redundantRow,
} from './v4_0_stores_catalog_convert';

// The reads and writes of the v3 and v4 Product and Collection assignment tables, shared by the
// upgrade helpers in v4_0_stores_catalog.ts and the Store mirror, which copies the v3 rows of a
// Channel when it writes the Channel's Store.

/** @internal */
export type CatalogEntity = 'product' | 'collection';

/** @internal */
export interface CatalogAssignmentTable {
    /** The table of the Store assignment entity, e.g. `product_store` */
    table: 'product_store' | 'collection_store';
    /** The v3 junction table of the entity's `channels` relation */
    legacyTable: string;
    entityIdColumn: string;
}

/** @internal */
export const catalogAssignmentTables: Record<CatalogEntity, CatalogAssignmentTable> = {
    product: { table: 'product_store', legacyTable: 'product_channels_channel', entityIdColumn: 'productId' },
    collection: {
        table: 'collection_store',
        legacyTable: 'collection_channels_channel',
        entityIdColumn: 'collectionId',
    },
};

/** @internal */
export const catalogEntities: CatalogEntity[] = ['product', 'collection'];

/**
 * Whether the v4 table, which exists, has no rows, and the v3 table has a row which needs one. A
 * row of an entity which is in its Store without a row needs none. Once `migrateStoreCatalog()` has
 * run, nothing does: it may have removed every v4 row, as in a single-channel install.
 */
export async function needsCopy(queryRunner: QueryRunner, config: CatalogAssignmentTable): Promise<boolean> {
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (
        !(await queryRunner.hasTable(legacyTable)) ||
        !(await queryRunner.hasTable(table)) ||
        (await hasRows(queryRunner, table)) ||
        (await hasRecordedStoreCatalogMigration(queryRunner))
    ) {
        return false;
    }
    const rows: unknown[] = await queryRunner.query(
        `SELECT 1 FROM ${escTable(queryRunner, legacyTable)} l
         WHERE NOT ${await redundantRow(queryRunner, config.table, config.legacyTable, 'l', 'channelId')} LIMIT 1`,
    );
    return rows.length > 0;
}

export async function hasRows(queryRunner: QueryRunner, table: string): Promise<boolean> {
    const rows: unknown[] = await queryRunner.query(`SELECT 1 FROM ${escTable(queryRunner, table)} LIMIT 1`);
    return rows.length > 0;
}

/**
 * Copies the v3 rows which are missing from the v4 table, of every Channel which has a Store, or
 * only of the given Channels. A row of an entity which is in its Store without a row is not
 * copied, so that running the copy again after `migrateStoreCatalog()` writes nothing it removed.
 */
export async function copyLegacyRows(
    queryRunner: QueryRunner,
    config: CatalogAssignmentTable,
    onlyChannelIds?: string[],
): Promise<{ copied: number }> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (
        onlyChannelIds?.length === 0 ||
        !(await queryRunner.hasTable(legacyTable)) ||
        !(await queryRunner.hasTable(table))
    ) {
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
    const result: QueryResult = await queryRunner.query(
        `INSERT INTO ${target} (${insertColumns})
         SELECT ${selectColumns} FROM ${source} l
         WHERE EXISTS (SELECT 1 FROM ${store} s WHERE s.${esc('id')} = l.${esc('channelId')})
         AND NOT ${await redundantRow(queryRunner, config.table, config.legacyTable, 'l', 'channelId')}
         ${onlyChannelIds ? `AND l.${esc('channelId')} IN (${onlyChannelIds.map(idLiteral).join(', ')})` : ''}
         AND NOT EXISTS (
             SELECT 1 FROM ${target} t
             WHERE t.${entityId} = l.${entityId} AND t.${esc('storeId')} = l.${esc('channelId')}
         )`,
        undefined,
        // A structured result, which carries the number of inserted rows
        true,
    );
    return { copied: result.affected ?? 0 };
}

/**
 * The v3 rows of Channels without a Store, which the copy skips, counted per Channel.
 */
export async function findRowsWithoutStore(
    queryRunner: QueryRunner,
    config: Pick<CatalogAssignmentTable, 'legacyTable'>,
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
         AND ${await notAPureSellerChannel(queryRunner, 'l')}
         GROUP BY l.${esc('channelId')}`,
    );
    return rows.map(row => ({ channelId: String(row.channelId), count: Number(row.count) }));
}

/**
 * The v3 rows which the v4 table does not have, of entities which are not in their Store without
 * a row either.
 */
export async function findMissingRows(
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
         AND NOT ${await redundantRow(queryRunner, config.table, config.legacyTable, 'l', 'channelId')}
         AND ${await notAPureSellerChannel(queryRunner, 'l')}
         ORDER BY l.${esc('channelId')}, l.${entityId}`,
    );
    return rows.map(row => ({ entityId: String(row.entityId), channelId: String(row.channelId) }));
}

/**
 * The v3 ProductVariant assignments which have no shop Listing, of variants which are not in their
 * Store without a row either.
 */
export async function findMissingVariantRows(
    queryRunner: QueryRunner,
): Promise<Array<{ entityId: string; channelId: string }>> {
    const { esc, tbl } = new MigrationSql(queryRunner);
    if (!(await queryRunner.hasTable(qualifiedTableName(queryRunner, LEGACY_VARIANT_TABLE)))) {
        return [];
    }
    // The conversion of Seller Channels turns shop Listings into Listings of the Seller whose
    // Channel had the ProductVariant, and these apply the v3 assignment too
    const ofItsSeller = (await queryRunner.hasTable(qualifiedTableName(queryRunner, SELLER_CHANNEL_TABLE)))
        ? `OR EXISTS (SELECT 1 FROM ${tbl(SELLER_CHANNEL_TABLE)} sc
               INNER JOIN ${tbl(LEGACY_VARIANT_TABLE)} sa ON sa.${esc('channelId')} = sc.${esc('channelId')}
               WHERE sc.${esc('sellerId')} = t.${esc('sellerId')}
               AND sa.${esc('productVariantId')} = l.${esc('productVariantId')})`
        : '';
    const rows: Array<{ entityId: string | number; channelId: string | number }> = await queryRunner.query(
        `SELECT l.${esc('productVariantId')} AS ${esc('entityId')}, l.${esc('channelId')} AS ${esc('channelId')}
         FROM ${tbl(LEGACY_VARIANT_TABLE)} l
         INNER JOIN ${tbl('product_variant')} pv ON pv.${esc('id')} = l.${esc('productVariantId')}
         WHERE pv.${esc('deletedAt')} IS NULL
         AND ${await notAPureSellerChannel(queryRunner, 'l')}
         AND NOT EXISTS (
             SELECT 1 FROM ${tbl('listing')} t
             WHERE t.${esc('productVariantId')} = l.${esc('productVariantId')}
             AND t.${esc('storeId')} = l.${esc('channelId')}
             AND (t.${esc('sellerId')} IS NULL ${ofItsSeller})
         )
         AND NOT ${await redundantRow(queryRunner, 'listing', LEGACY_VARIANT_TABLE, 'l', 'channelId')}
         ORDER BY l.${esc('channelId')}, l.${esc('productVariantId')}`,
    );
    return rows.map(row => ({ entityId: String(row.entityId), channelId: String(row.channelId) }));
}

/** A Channel id read from the database, as an SQL literal. */
function idLiteral(id: string): string {
    return `'${id.replace(/'/g, "''")}'`;
}

/**
 * Copies the v3 Product and Collection assignments of the given Channels which the v4 tables lack,
 * if the v3 tables still exist. The Store mirror calls it when it writes the Store of a Channel
 * which had none, such as one that a v3 server created: no v4 server can have changed the
 * assignments of that Channel before its Store existed, so its v3 rows are current.
 *
 * @internal
 */
export async function copyLegacyCatalogAssignmentsOfChannels(
    queryRunner: QueryRunner,
    channelIds: string[],
): Promise<{ products: number; collections: number }> {
    const products = await copyLegacyRows(queryRunner, catalogAssignmentTables.product, channelIds);
    const collections = await copyLegacyRows(queryRunner, catalogAssignmentTables.collection, channelIds);
    return { products: products.copied, collections: collections.copied };
}

/**
 * A condition which leaves out the v3 rows of the Channels which `migrateChannelsFromV3()`
 * converted to pure Sellers: they have no Store, and the conversion gave their ProductVariants to
 * the Seller's Listings.
 */
async function notAPureSellerChannel(queryRunner: QueryRunner, alias: string): Promise<string> {
    const { esc, tbl } = new MigrationSql(queryRunner);
    if (!(await queryRunner.hasTable(qualifiedTableName(queryRunner, SELLER_CHANNEL_TABLE)))) {
        return '1 = 1';
    }
    return `NOT EXISTS (SELECT 1 FROM ${tbl(SELLER_CHANNEL_TABLE)} sc
        WHERE sc.${esc('channelId')} = ${alias}.${esc('channelId')} AND sc.${esc('kind')} = '${PURE_SELLER_KIND}')`;
}
