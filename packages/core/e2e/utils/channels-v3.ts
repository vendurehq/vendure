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
 * Each part is the rewind of the spec of its helper. The Store, Market and SalesChannel mirror,
 * the pools and the owners of stock locations, payment methods, promotions and shipping methods
 * are left: their helpers find nothing to do on them.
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
