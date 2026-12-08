import { QueryRunner } from 'typeorm';

import { rewindOrderLineSellersToV3 } from './order-line-sellers-v3';
import { moveEntriesToV3Table } from './prices-v3';
import { createLegacyTables } from './role-assignments-v3';
import { rewindStoreCatalogToV3 } from './store-catalog-migration-suite';

/**
 * Puts the data of a fixture, which v4 code built, back in the shape of a v3 database whose
 * schema is not yet migrated: the role grants, Customer memberships and API key Channels in the
 * v3 join tables, the catalog assignments in the v3 Channel tables, the prices in
 * `product_variant_price`, and `order_line.sellerChannelId` with Orders that have no Store.
 *
 * Each part is the rewind of the spec of its helper. Last, the Store, Market and SalesChannel
 * mirror and the Stores' PriceLists are deleted (see {@link deleteStoreMirrorRows}), so that the
 * migration writes them from the Channels, as on a v3 database. The pools and the owners of stock
 * locations, payment methods, promotions and shipping methods are left: their helpers find
 * nothing to do on them.
 */
export async function rewindChannelsToV3(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    // Reads the Stores of the Orders, so it goes before anything else changes them
    await rewindOrderLineSellersToV3(queryRunner);
    // Builds customer_channels_channel from the links, before they are deleted below
    await createLegacyTables(queryRunner);
    // In v3 every Customer is also a member of the default Channel
    await queryRunner.query(
        `INSERT INTO ${esc('customer_channels_channel')} (${esc('customerId')}, ${esc('channelId')})
         SELECT cu.${esc('id')}, c.${esc('id')}
         FROM ${esc('customer')} cu
         INNER JOIN ${esc('channel')} c ON c.${esc('code')} = '__default_channel__'
         WHERE NOT EXISTS (SELECT 1 FROM ${esc('customer_channels_channel')} m
             WHERE m.${esc('customerId')} = cu.${esc('id')} AND m.${esc('channelId')} = c.${esc('id')})`,
    );
    await queryRunner.query(`DELETE FROM ${esc('customer_store')}`);
    await rewindStoreCatalogToV3(queryRunner);
    await moveEntriesToV3Table(queryRunner.connection);
    await queryRunner.query(
        `UPDATE ${esc('settings_store_entry')}
         SET ${esc('scope')} = REPLACE(${esc('scope')}, 'store:', 'channel:')
         WHERE ${esc('scope')} LIKE '%store:%'`,
    );
    await deleteStoreMirrorRows(queryRunner);
}

const MIRROR_TABLES = ['store', 'market', 'sales_channel'];

/**
 * Deletes every Store, Market and SalesChannel, and the PriceLists of the Stores. A v3 database
 * has none of them, nor the rows which refer to a Market or SalesChannel: those rows are deleted,
 * or their column set to null. The columns which refer to a Store are left with the Store's id,
 * which is its Channel's id, and the migration writes the Store again under that id. So the
 * foreign keys are not checked while the rows are deleted.
 */
async function deleteStoreMirrorRows(queryRunner: QueryRunner): Promise<void> {
    const { connection } = queryRunner;
    const esc = (name: string) => connection.driver.escape(name);
    const storeList = `${esc('ownerStoreId')} IS NOT NULL`;
    await withoutForeignKeyChecks(queryRunner, async () => {
        for (const metadata of connection.entityMetadatas) {
            if (MIRROR_TABLES.includes(metadata.tableName)) {
                continue;
            }
            for (const fk of metadata.foreignKeys) {
                const referenced = fk.referencedEntityMetadata.tableName;
                const [column] = fk.columnNames;
                const isMirror = referenced === 'market' || referenced === 'sales_channel';
                if (!(isMirror || referenced === 'price_list')) {
                    continue;
                }
                const where = isMirror
                    ? `${esc(column)} IS NOT NULL`
                    : `${esc(column)} IN (SELECT ${esc('id')} FROM ${esc('price_list')} WHERE ${storeList})`;
                const nullable = fk.columns.every(c => c.isNullable);
                await queryRunner.query(
                    nullable && metadata.tableType !== 'junction'
                        ? `UPDATE ${esc(metadata.tableName)} SET ${esc(column)} = NULL WHERE ${where}`
                        : `DELETE FROM ${esc(metadata.tableName)} WHERE ${where}`,
                );
            }
        }
        await queryRunner.query(`DELETE FROM ${esc('price_list')} WHERE ${storeList}`);
        for (const table of ['sales_channel', 'market', 'store']) {
            await queryRunner.query(`DELETE FROM ${esc(table)}`);
        }
    });
}

/** Runs `run` with the foreign key checks of the connection off. */
export async function withoutForeignKeyChecks(
    queryRunner: QueryRunner,
    run: () => Promise<void>,
): Promise<void> {
    const type = queryRunner.connection.options.type;
    const [off, on] =
        type === 'postgres'
            ? ['SET session_replication_role = replica', 'SET session_replication_role = DEFAULT']
            : type === 'mysql' || type === 'mariadb'
              ? ['SET FOREIGN_KEY_CHECKS = 0', 'SET FOREIGN_KEY_CHECKS = 1']
              : ['PRAGMA foreign_keys = OFF', 'PRAGMA foreign_keys = ON'];
    await queryRunner.query(off);
    try {
        await run();
    } finally {
        await queryRunner.query(on);
    }
}

/**
 * Stands in for the generated statements of the v4 migration, which run between
 * `prepareChannelsMigration()` and `migrateChannelsFromV3()`: they drop the v3 column of the
 * seller Channel of each order line.
 */
export async function runGeneratedV4Statements(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await queryRunner.query(`ALTER TABLE ${esc('order_line')} DROP COLUMN ${esc('sellerChannelId')}`);
}

/** The number of rows of each table which the migration writes, to show that a second run writes nothing. */
export async function countMigratedRows(queryRunner: QueryRunner): Promise<Record<string, number>> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const tables = [
        'store',
        'market',
        'sales_channel',
        'customer_pool',
        'customer',
        'customer_store',
        'role_assignment',
        'product_store',
        'collection_store',
        'listing',
        'price_list',
        'price_list_entry',
    ];
    const counts: Record<string, number> = {};
    for (const table of tables) {
        const [row]: Array<{ n: unknown }> = await queryRunner.query(
            `SELECT COUNT(*) AS ${esc('n')} FROM ${esc(table)}`,
        );
        counts[table] = Number(row.n);
    }
    return counts;
}
