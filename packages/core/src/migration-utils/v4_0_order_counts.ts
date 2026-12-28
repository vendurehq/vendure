import type { ID } from '@vendure/common/lib/shared-types';

import { compareIdsForLockOrder } from '../service/helpers/utils/stock-lock-order';

import { MigrationSql, SELLER_ORDER_TYPE } from './migration-sql';

// Which Store each v3 Order goes to, and how many Orders each Store gets. It only reads, so the
// upgrade previews of the CLI use it too.

/** Holds the Seller of each v3 seller line between the two helpers. @internal */
export const ORDER_LINE_SELLER_WORK_TABLE = 'v4_order_line_seller';

function sameId(a?: ID | null, b?: ID | null): boolean {
    return a != null && b != null && String(a) === String(b);
}

/**
 * The query for the seller Channels of the lines of some Orders (`:...orderIds`): from the v3
 * `sellerChannelId` column while it still exists, else consulting `v4_order_line_seller` while
 * `migrateOrderLineSellers()` has not copied and dropped it yet, and else the Channels of the
 * Seller of each line.
 *
 * @internal
 */
export async function getLineSellerChannelsSql(sql: MigrationSql): Promise<string> {
    const { esc, tbl } = sql;
    const orderLineCols = await sql.columns('order_line');
    if (orderLineCols.includes('sellerChannelId')) {
        return `SELECT DISTINCT ${esc('orderId')} AS ${esc('orderId')}, ${esc('sellerChannelId')} AS ${esc('sellerChannelId')}
           FROM ${tbl('order_line')}
           WHERE ${esc('orderId')} IN (:...orderIds) AND ${esc('sellerChannelId')} IS NOT NULL`;
    }
    if (await sql.hasTable(ORDER_LINE_SELLER_WORK_TABLE)) {
        const sellerIdExpr = orderLineCols.includes('sellerId')
            ? `COALESCE(ol.${esc('sellerId')}, w.${esc('sellerId')})`
            : `w.${esc('sellerId')}`;
        return `SELECT DISTINCT ol.${esc('orderId')} AS ${esc('orderId')}, c.${esc('id')} AS ${esc('sellerChannelId')}
           FROM ${tbl('order_line')} ol
           LEFT JOIN ${tbl(ORDER_LINE_SELLER_WORK_TABLE)} w ON w.${esc('orderLineId')} = ol.${esc('id')}
           INNER JOIN ${tbl('channel')} c ON c.${esc('sellerId')} = ${sellerIdExpr}
           WHERE ol.${esc('orderId')} IN (:...orderIds)`;
    }
    return `SELECT DISTINCT ol.${esc('orderId')} AS ${esc('orderId')}, c.${esc('id')} AS ${esc('sellerChannelId')}
           FROM ${tbl('order_line')} ol INNER JOIN ${tbl('channel')} c ON c.${esc('sellerId')} = ol.${esc('sellerId')}
           WHERE ol.${esc('orderId')} IN (:...orderIds)`;
}

/**
 * The Channel whose Store an Order that is not a seller Order goes to: the Channel it was placed
 * in, leaving out the default Channel and the Channels of the sellers of its lines. With several,
 * the one with the lowest id, and with none, the default Channel.
 *
 * @internal
 */
export function chooseOrderChannel(channelIds: ID[], defaultChannelId: ID, sellerChannelIds: ID[]): ID {
    const sorted = [...channelIds].sort(compareIdsForLockOrder);
    const nonDefault = sorted.filter(id => !sameId(id, defaultChannelId));
    return (
        nonDefault.find(id => !sellerChannelIds.some(s => sameId(s, id))) ?? nonDefault[0] ?? defaultChannelId
    );
}

const ORDER_BATCH_SIZE = 500;

/** The counts of `countOrdersByChannel()`, by Channel id. @internal */
export type OrderCountsByChannel = Map<string, { orders: number; sellerOrders: number }>;

/**
 * The Orders which `migrateOrdersToStores()` gives to the Store of each Channel, by Channel id,
 * from the v3 Channels of the Orders: `orders` other than seller Orders, and the `sellerOrders`
 * of those, which go to the Store of their aggregate Order. It counts as it reads the Orders in
 * batches, so it holds one batch at a time. Empty once the v3 table is gone.
 *
 * @internal
 */
export async function countOrdersByChannel(
    sql: MigrationSql,
    defaultChannelId: ID,
): Promise<OrderCountsByChannel> {
    const { esc, tbl } = sql;
    const counts = new Map<string, { orders: number; sellerOrders: number }>();
    if (!(await sql.hasTable('order_channels_channel'))) {
        return counts;
    }
    const lineSellerChannelsSql = await getLineSellerChannelsSql(sql);
    let lastId: ID | undefined;
    for (;;) {
        const after = lastId == null ? '' : `WHERE ${esc('id')} > :lastId`;
        const orders = await sql.rows<{ id: ID; type: string; aggregateOrderId: ID | null }>(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('type')} AS ${esc('type')},
                ${esc('aggregateOrderId')} AS ${esc('aggregateOrderId')}
             FROM ${tbl('order')} ${after} ORDER BY ${esc('id')} LIMIT ${ORDER_BATCH_SIZE}`,
            { lastId },
        );
        if (!orders.length) {
            break;
        }
        lastId = orders[orders.length - 1].id;
        // A seller Order is counted with its aggregate Order, below
        const storeOrders = orders.filter(o => !(o.type === SELLER_ORDER_TYPE && o.aggregateOrderId != null));
        if (!storeOrders.length) {
            continue;
        }
        const orderIds = storeOrders.map(o => o.id);
        const assignments = await sql.rows<{ orderId: ID; channelId: ID }>(
            `SELECT ${esc('orderId')} AS ${esc('orderId')}, ${esc('channelId')} AS ${esc('channelId')}
             FROM ${tbl('order_channels_channel')} WHERE ${esc('orderId')} IN (:...orderIds)`,
            { orderIds },
        );
        const sellerChannels = await sql.rows<{ orderId: ID; sellerChannelId: ID }>(lineSellerChannelsSql, {
            orderIds,
        });
        const sellerOrders = await sql.rows<{ aggregateOrderId: ID; n: unknown }>(
            `SELECT ${esc('aggregateOrderId')} AS ${esc('aggregateOrderId')}, COUNT(*) AS ${esc('n')}
             FROM ${tbl('order')}
             WHERE ${esc('type')} = :sellerType AND ${esc('aggregateOrderId')} IN (:...orderIds)
             GROUP BY ${esc('aggregateOrderId')}`,
            { sellerType: SELLER_ORDER_TYPE, orderIds },
        );
        for (const order of storeOrders) {
            const channelId = String(
                chooseOrderChannel(
                    assignments.filter(a => sameId(a.orderId, order.id)).map(a => a.channelId),
                    defaultChannelId,
                    sellerChannels.filter(s => sameId(s.orderId, order.id)).map(s => s.sellerChannelId),
                ),
            );
            const count = counts.get(channelId) ?? { orders: 0, sellerOrders: 0 };
            count.orders += 1;
            count.sellerOrders += Number(
                sellerOrders.find(s => sameId(s.aggregateOrderId, order.id))?.n ?? 0,
            );
            counts.set(channelId, count);
        }
    }
    return counts;
}
