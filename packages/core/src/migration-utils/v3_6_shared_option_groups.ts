/* eslint-disable no-console */
// This one-time v3.6 migration helper must remain exported indefinitely: user migrations
// import it directly, so removing the export would break compilation of any committed
// migration that calls it. The guard against the already-migrated state makes it a safe no-op
// once the migration has run.
import { QueryRunner } from 'typeorm';

import { getDataSource } from '../connection/get-data-source';

import { escTable, qualifiedTableName } from './v4_0_role_assignments';
import { findCatalogAssignmentTable } from './v4_0_stores_catalog';

/**
 * @description
 * Populates the new join tables for shared, channel-aware ProductOptionGroups
 * using data from the existing `productId` FK column on `product_option_group`.
 *
 * Call this from your migration's `up()` method **after** the new join tables
 * have been created and **before** the `productId` column is dropped.
 *
 * ```ts
 * import { MigrationInterface, QueryRunner } from 'typeorm';
 * import { migrateProductOptionGroupData } from '\@vendure/core';
 *
 * export class SharedOptionGroups1234567890 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // --- Auto-generated DDL starts here ---
 *         // (Create new join tables and FK constraints)
 *         // ...
 *
 *         // --- Populate new tables with existing data ---
 *         await migrateProductOptionGroupData(queryRunner);
 *
 *         // --- Auto-generated DDL continues ---
 *         // (Drop old productId FK and column)
 *         // ...
 *     }
 *
 *     public async down(queryRunner: QueryRunner): Promise<any> {
 *         // Auto-generated reverse DDL
 *     }
 * }
 * ```
 *
 * @since 3.6.0
 * @docsCategory migration
 */
export async function migrateProductOptionGroupData(queryRunner: QueryRunner): Promise<void> {
    const hasProductId = await queryRunner.hasColumn(
        qualifiedTableName(queryRunner, 'product_option_group'),
        'productId',
    );
    if (!hasProductId) {
        console.log(
            'The productId column on product_option_group does not exist. ' +
                'Skipping data migration (already completed?).',
        );
        return;
    }

    const esc = (name: string) => getDataSource(queryRunner).driver.escape(name);
    // Tables with the entityPrefix and, on Postgres, the schema of the connection options
    const tbl = (name: string) => escTable(queryRunner, qualifiedTableName(queryRunner, name));
    // The v3 product_channels_channel table, or its v4 replacement keyed by Store, where each Store
    // has the id of its Channel
    const productAssignments = await findCatalogAssignmentTable(queryRunner, 'product');
    const productChannels = escTable(queryRunner, productAssignments.table);
    const productChannelId = esc(productAssignments.scopeIdColumn);

    // 1. Populate Product <-> ProductOptionGroup join table from existing FK
    await queryRunner.query(
        `INSERT INTO ${tbl('product_option_groups_product_option_group')} (${esc('productId')}, ${esc('productOptionGroupId')})
         SELECT ${esc('productId')}, ${esc('id')} FROM ${tbl('product_option_group')} pog
         WHERE pog.${esc('productId')} IS NOT NULL
         AND NOT EXISTS (
             SELECT 1 FROM ${tbl('product_option_groups_product_option_group')} j
             WHERE j.${esc('productId')} = pog.${esc('productId')} AND j.${esc('productOptionGroupId')} = pog.${esc('id')}
         )`,
    );

    // 2. Populate ProductOptionGroup channel assignments (inherit from parent product's channels)
    await queryRunner.query(
        `INSERT INTO ${tbl('product_option_group_channels_channel')} (${esc('productOptionGroupId')}, ${esc('channelId')})
         SELECT DISTINCT pog.${esc('id')}, pc.${productChannelId}
         FROM ${tbl('product_option_group')} pog
         INNER JOIN ${productChannels} pc ON pc.${esc('productId')} = pog.${esc('productId')}
         WHERE pog.${esc('productId')} IS NOT NULL
         AND NOT EXISTS (
             SELECT 1 FROM ${tbl('product_option_group_channels_channel')} j
             WHERE j.${esc('productOptionGroupId')} = pog.${esc('id')} AND j.${esc('channelId')} = pc.${productChannelId}
         )`,
    );

    // 3. Populate ProductOption channel assignments (inherit from parent group's channels)
    await queryRunner.query(
        `INSERT INTO ${tbl('product_option_channels_channel')} (${esc('productOptionId')}, ${esc('channelId')})
         SELECT DISTINCT po.${esc('id')}, pogc.${esc('channelId')}
         FROM ${tbl('product_option')} po
         INNER JOIN ${tbl('product_option_group_channels_channel')} pogc ON pogc.${esc('productOptionGroupId')} = po.${esc('groupId')}
         WHERE NOT EXISTS (
             SELECT 1 FROM ${tbl('product_option_channels_channel')} j
             WHERE j.${esc('productOptionId')} = po.${esc('id')} AND j.${esc('channelId')} = pogc.${esc('channelId')}
         )`,
    );

    // 4. Handle orphaned option groups (NULL productId) — assign to default channel
    await queryRunner.query(
        `INSERT INTO ${tbl('product_option_group_channels_channel')} (${esc('productOptionGroupId')}, ${esc('channelId')})
         SELECT pog.${esc('id')}, (SELECT ${esc('id')} FROM ${tbl('channel')} WHERE ${esc('code')} = '__default_channel__')
         FROM ${tbl('product_option_group')} pog
         WHERE pog.${esc('id')} NOT IN (SELECT ${esc('productOptionGroupId')} FROM ${tbl('product_option_group_channels_channel')})`,
    );

    // 5. Handle orphaned options — assign to default channel
    await queryRunner.query(
        `INSERT INTO ${tbl('product_option_channels_channel')} (${esc('productOptionId')}, ${esc('channelId')})
         SELECT po.${esc('id')}, (SELECT ${esc('id')} FROM ${tbl('channel')} WHERE ${esc('code')} = '__default_channel__')
         FROM ${tbl('product_option')} po
         WHERE po.${esc('id')} NOT IN (SELECT ${esc('productOptionId')} FROM ${tbl('product_option_channels_channel')})`,
    );

    console.log('Successfully migrated ProductOptionGroup data to new join tables.');
}
