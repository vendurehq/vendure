import { ID } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { QueryRunner, Table } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';

import { idColumnOptions, MigrationSql, SELLER_ORDER_TYPE } from './migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { ORDER_LINE_SELLER_WORK_TABLE } from './v4_0_order_counts';

/**
 * @description
 * The result of {@link migrateOrderLineSellers}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderLineSellersMigrationResult {
    /** The number of OrderLines which were given the Seller of their v3 seller Channel. */
    lines: number;
    /** The number of seller Orders which were given the Seller of their lines. */
    sellerOrders: number;
    /**
     * The codes of the seller Orders which still have no Seller: none of their lines had a
     * seller Channel with a Seller. They keep a `null` Seller.
     */
    sellerOrdersWithoutSeller: string[];
}

const LEGACY_COLUMN = 'sellerChannelId';

/**
 * @description
 * The first step of {@link migrateOrderLineSellers}: call it **before** the generated statements,
 * which drop the `sellerChannelId` column of `order_line`. It copies the Seller of each line's
 * seller Channel into a work table, `v4_order_line_seller`, which `migrateOrderLineSellers()`
 * reads and drops. A line whose seller Channel is the default Channel was the shop's own, and
 * keeps no Seller. Returns the number of lines copied.
 *
 * It does nothing on a database without the column, and copies again when run again before
 * `migrateOrderLineSellers()`.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function prepareOrderLineSellers(queryRunner: QueryRunner): Promise<number> {
    // Raw SQL with known columns only: the database is still in its v3 shape
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    if (!(await sql.columns('order_line')).includes(LEGACY_COLUMN)) {
        return 0;
    }
    if (await sql.hasTable(ORDER_LINE_SELLER_WORK_TABLE)) {
        await queryRunner.dropTable(sql.qualified(ORDER_LINE_SELLER_WORK_TABLE));
    }
    const orderLineIdCol = (await queryRunner.getTable(sql.qualified('order_line')))?.findColumnByName('id');
    const sellerIdCol = (await queryRunner.getTable(sql.qualified('channel')))?.findColumnByName('sellerId');
    await queryRunner.createTable(
        new Table({
            name: sql.qualified(ORDER_LINE_SELLER_WORK_TABLE),
            columns: [
                idColumnOptions('orderLineId', orderLineIdCol, { isPrimary: true }),
                idColumnOptions('sellerId', sellerIdCol),
            ],
        }),
    );
    // A line of the default Channel was the shop's own, and keeps no Seller
    await queryRunner.query(
        `INSERT INTO ${tbl(ORDER_LINE_SELLER_WORK_TABLE)} (${esc('orderLineId')}, ${esc('sellerId')})
         SELECT l.${esc('id')}, c.${esc('sellerId')}
         FROM ${tbl('order_line')} l INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = l.${esc(LEGACY_COLUMN)}
         WHERE c.${esc('sellerId')} IS NOT NULL AND c.${esc('code')} <> '${V3_DEFAULT_CHANNEL_CODE}'`,
    );
    const [{ count }] = await sql.rows<{ count: number | string }>(
        `SELECT COUNT(*) AS ${esc('count')} FROM ${tbl(ORDER_LINE_SELLER_WORK_TABLE)}`,
    );
    Logger.info(`Copied the Sellers of ${Number(count)} OrderLine(s) for migrateOrderLineSellers().`);
    return Number(count);
}

/**
 * @description
 * Records the Seller of each v3 OrderLine and seller Order. It has two steps: call
 * {@link prepareOrderLineSellers} before the generated statements, and this helper after them.
 *
 * In v3 an OrderLine recorded the Channel of its seller (`sellerChannelId`), which the
 * `OrderSellerStrategy` set. In v4 it records the {@link Seller} (`sellerId`), which the customer
 * chooses when adding the line. Each line gets the Seller of its seller Channel, which
 * `prepareOrderLineSellers()` copied, and each seller Order the Seller of its lines. Then the work
 * table is dropped. `migrateOrdersToStores()` gives a seller Order the Store and Market of its
 * aggregate Order.
 *
 * Lines and Orders which already have a Seller are left alone, so it is safe to run again. It
 * throws when there is no work table while seller Orders have no Seller, which means that
 * `prepareOrderLineSellers()` did not run before the generated statements: restore the backup,
 * add the call, and run the migration again.
 *
 * @example
 * ```ts
 * import { migrateOrderLineSellers, migrateOrdersToStores, prepareOrderLineSellers } from '\@vendure/core/upgrade';
 *
 * // In the v4 migration
 * await prepareOrderLineSellers(queryRunner);
 * // ... the generated statements ...
 * await migrateOrderLineSellers(queryRunner);
 * await migrateOrdersToStores(queryRunner);
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateOrderLineSellers(
    queryRunner: QueryRunner,
): Promise<OrderLineSellersMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const sellerOrdersWithoutSellerSql = `SELECT ${esc('code')} FROM ${tbl('order')}
        WHERE ${esc('type')} = :sellerType AND ${esc('sellerId')} IS NULL ORDER BY ${esc('id')}`;
    if (!(await sql.hasTable(ORDER_LINE_SELLER_WORK_TABLE))) {
        const unprepared = await sql.rows<{ code: string }>(sellerOrdersWithoutSellerSql, {
            sellerType: SELLER_ORDER_TYPE,
        });
        if (unprepared.length) {
            throw new Error(
                `${unprepared.length} seller Order(s) have no Seller, and there is no ${ORDER_LINE_SELLER_WORK_TABLE} ` +
                    'table to find their Sellers in. prepareOrderLineSellers() must run before the ' +
                    'generated statements. Restore the backup, add the call, and run the migration again.',
            );
        }
        return { lines: 0, sellerOrders: 0, sellerOrdersWithoutSeller: [] };
    }
    const lines = await sql.run(
        `UPDATE ${tbl('order_line')} SET ${esc('sellerId')} = (
            SELECT w.${esc('sellerId')} FROM ${tbl(ORDER_LINE_SELLER_WORK_TABLE)} w WHERE w.${esc('orderLineId')} = ${tbl('order_line')}.${esc('id')}
         )
         WHERE ${esc('sellerId')} IS NULL
         AND EXISTS (SELECT 1 FROM ${tbl(ORDER_LINE_SELLER_WORK_TABLE)} w WHERE w.${esc('orderLineId')} = ${tbl('order_line')}.${esc('id')})`,
    );
    // The Seller of a seller Order's lines, which are all of its Seller
    const sellerOrderLines = await sql.rows<{ id: ID; sellerId: ID }>(
        `SELECT DISTINCT o.${esc('id')} AS ${esc('id')}, l.${esc('sellerId')} AS ${esc('sellerId')}
         FROM ${tbl('order')} o INNER JOIN ${tbl('order_line')} l ON l.${esc('orderId')} = o.${esc('id')}
         WHERE o.${esc('type')} = :sellerType AND o.${esc('sellerId')} IS NULL AND l.${esc('sellerId')} IS NOT NULL`,
        { sellerType: SELLER_ORDER_TYPE },
    );
    // One Seller for each seller Order
    const sellerOrders = new Map<string, { id: ID; sellerId: ID }>();
    for (const row of sellerOrderLines) {
        if (!sellerOrders.has(String(row.id))) {
            sellerOrders.set(String(row.id), row);
        }
    }
    const bySeller = new Map<string, { sellerId: ID; ids: ID[] }>();
    for (const { id, sellerId } of sellerOrders.values()) {
        const group = bySeller.get(String(sellerId)) ?? { sellerId, ids: [] };
        group.ids.push(id);
        bySeller.set(String(sellerId), group);
    }
    for (const group of bySeller.values()) {
        for (const ids of chunk(group.ids, IN_LIST_CHUNK_SIZE)) {
            await sql.run(
                `UPDATE ${tbl('order')} SET ${esc('sellerId')} = :sellerId WHERE ${esc('id')} IN (:...ids)`,
                { sellerId: group.sellerId, ids },
            );
        }
    }
    const withoutSeller = await sql.rows<{ code: string }>(sellerOrdersWithoutSellerSql, {
        sellerType: SELLER_ORDER_TYPE,
    });
    await queryRunner.dropTable(sql.qualified(ORDER_LINE_SELLER_WORK_TABLE));
    Logger.info(`Gave ${lines} OrderLine(s) and ${sellerOrders.size} seller Order(s) their Seller.`);
    if (withoutSeller.length) {
        Logger.warn(
            `${withoutSeller.length} seller Order(s) have no Seller, as none of their lines had a seller ` +
                `Channel with a Seller: ${withoutSeller.map(o => o.code).join(', ')}`,
        );
    }
    return {
        lines,
        sellerOrders: sellerOrders.size,
        sellerOrdersWithoutSeller: withoutSeller.map(o => o.code),
    };
}

export { ORDER_LINE_SELLER_WORK_TABLE };
