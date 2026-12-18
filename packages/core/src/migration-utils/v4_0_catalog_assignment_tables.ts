import type { QueryRunner } from 'typeorm';

import { escTable, qualifiedTableName } from './migration-sql';

// The v3 and v4 tables of the Product and Collection assignments, and which of them a helper reads.
// It only reads, so the upgrade previews of the CLI use it too.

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

export async function hasRows(queryRunner: QueryRunner, table: string): Promise<boolean> {
    const rows: unknown[] = await queryRunner.query(`SELECT 1 FROM ${escTable(queryRunner, table)} LIMIT 1`);
    return rows.length > 0;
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
