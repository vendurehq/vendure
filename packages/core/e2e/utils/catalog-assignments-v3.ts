import { QueryRunner } from 'typeorm';

/**
 * Rebuilds the v3 `product_channels_channel` and `collection_channels_channel` tables from the v4
 * `product_store` and `collection_store` rows, and deletes the v4 rows: the shape of a database
 * after the generated v4 statements have run, and before `migrateCatalogAssignmentsToStores()`.
 */
export async function rewindCatalogAssignmentsToV3Tables(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await queryRunner.query(
        `CREATE TABLE ${esc('product_channels_channel')} AS
         SELECT ${esc('productId')}, ${esc('storeId')} AS ${esc('channelId')}, ${esc('enabled')}
         FROM ${esc('product_store')}`,
    );
    await queryRunner.query(
        `CREATE TABLE ${esc('collection_channels_channel')} AS
         SELECT ${esc('collectionId')}, ${esc('storeId')} AS ${esc('channelId')}
         FROM ${esc('collection_store')}`,
    );
    await queryRunner.query(`DELETE FROM ${esc('product_store')}`);
    await queryRunner.query(`DELETE FROM ${esc('collection_store')}`);
}

/**
 * Copies the rows of the v3 tables back to the v4 tables as they were, and drops the v3 tables.
 * It does not use `migrateCatalogAssignmentsToStores()`, which leaves out the rows of an `ALL`
 * Store which lists the entity without one.
 */
export async function restoreCatalogAssignmentsFromV3Tables(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    if (await queryRunner.hasTable('product_channels_channel')) {
        await queryRunner.query(
            `INSERT INTO ${esc('product_store')} (${esc('productId')}, ${esc('storeId')}, ${esc('enabled')})
             SELECT ${esc('productId')}, ${esc('channelId')}, ${esc('enabled')} FROM ${esc('product_channels_channel')}`,
        );
    }
    if (await queryRunner.hasTable('collection_channels_channel')) {
        await queryRunner.query(
            `INSERT INTO ${esc('collection_store')} (${esc('collectionId')}, ${esc('storeId')})
             SELECT ${esc('collectionId')}, ${esc('channelId')} FROM ${esc('collection_channels_channel')}`,
        );
    }
    await dropV3CatalogAssignmentTables(queryRunner);
}

export async function dropV3CatalogAssignmentTables(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['product_channels_channel', 'collection_channels_channel']) {
        if (await queryRunner.hasTable(table)) {
            await queryRunner.dropTable(table);
        }
    }
}
