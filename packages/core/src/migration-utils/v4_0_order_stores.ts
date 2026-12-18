import { ID } from '@vendure/common/lib/shared-types';
import { DataSource, QueryRunner, TableColumn } from 'typeorm';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { Order } from '../entity/order/order.entity';
import { compareIdsForLockOrder } from '../service/helpers/utils/stock-lock-order';

import { escTable, MigrationSql, SELLER_ORDER_TYPE, withSqliteForeignKeysOff } from './migration-sql';
import { storeIdOfChannel, V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { V4DataMigrationRefusal } from './v4_0_data_migration_refusal';
import { ORDER_LINE_SELLER_WORK_TABLE } from './v4_0_order_line_sellers';

/**
 * @description
 * The Orders which {@link migrateOrdersToStores} could give no Market, because their Store has
 * no Market in their currency, such as a currency removed from the Channel since. They keep a
 * `null` Market and are priced in the Market of the request. Create a Market of the Store in the
 * currency, and run the helper again, to give them one.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrdersWithoutMarket {
    storeId: ID;
    currencyCode: string;
    orderCount: number;
}

/**
 * @description
 * The result of {@link migrateOrdersToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderStoresMigrationResult {
    /** The number of Orders which were given their Store, Market and SalesChannel. Those listed in `withoutMarket` are not counted. */
    migrated: number;
    withoutMarket: OrdersWithoutMarket[];
    /**
     * The seller Orders among `migrated`. Each was given the Store, Market and SalesChannel of its
     * aggregate Order, rather than those of its seller's Channel.
     */
    sellerOrders: number;
    /**
     * The Orders left without a Store. `removeLegacyChannelTables()` refuses to drop the v3 tables
     * while there are any.
     */
    withoutStore: number;
}

const BATCH_SIZE = 500;

/**
 * @description
 * Gives each v3 Order its Store, Market and SalesChannel. Run it after `migrateChannelsToStores()`.
 *
 * In v3 an Order was assigned to the default Channel and to the Channel it was placed in. Its
 * Store is the Store of that Channel, leaving out the Channels of the sellers of its lines: the
 * default Channel's Store when it has no other, and the Channel with the lowest id when it has
 * several. The Market is the Store's default Market if it has the Order's currency, else the
 * Store's first Market in that currency, and the SalesChannel is the Store's first. An Order whose
 * Store has no Market in its currency keeps a `null` Market, and is listed in the result.
 *
 * A seller Order, which v3 assigned to its seller's Channel, gets the Store, Market and
 * SalesChannel of its aggregate Order, where the customer bought. The seller of its lines is
 * recorded by `migrateOrderLineSellers()`, which may run before or after this helper.
 *
 * It leaves the `storeId` column nullable: the generated v4 migration adds it nullable to a v3
 * database, as the Stores don't exist yet, and v3 servers, which may still run during a rolling
 * deployment, create Orders without it. `removeLegacyChannelTables()` runs this helper again, for
 * the Orders which v3 servers created since, and then makes the column NOT NULL, as the Order
 * entity declares it.
 *
 * Orders which already have a Store and a Market are left alone, so it is safe to run again, for
 * example after a rolling deployment in which v3 servers still created Orders, or after creating a
 * Market for Orders which had none.
 *
 * @example
 * ```ts
 * import { migrateChannelsToStores, migrateOrdersToStores } from '\@vendure/core';
 *
 * // In the v4 migration, after the generated statements
 * await migrateChannelsToStores(queryRunner);
 * await migrateOrdersToStores(queryRunner);
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateOrdersToStores(queryRunner: QueryRunner): Promise<OrderStoresMigrationResult> {
    // Raw SQL with known columns only: the database may be behind the entities
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const [defaultChannel] = await sql.rows<{ id: ID }>(
        `SELECT ${esc('id')} FROM ${tbl('channel')} WHERE ${esc('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    const stores = await sql.rows<{ id: ID; defaultMarketId: ID | null }>(
        `SELECT ${esc('id')}, ${esc('defaultMarketId')} FROM ${tbl('store')}`,
    );
    if (!defaultChannel || !stores.some(s => idsAreEqual(s.id, storeIdOfChannel(defaultChannel.id)))) {
        throw new Error(
            'The default Channel has no Store. Call migrateChannelsToStores() before migrateOrdersToStores().',
        );
    }
    const markets = (
        await sql.rows<{ id: ID; storeId: ID; currencyCode: string }>(
            `SELECT ${esc('id')}, ${esc('storeId')}, ${esc('currencyCode')} FROM ${tbl('market')}`,
        )
    ).sort((a, b) => compareIdsForLockOrder(a.id, b.id));
    const salesChannels = (
        await sql.rows<{ id: ID; storeId: ID }>(
            `SELECT ${esc('id')}, ${esc('storeId')} FROM ${tbl('sales_channel')}`,
        )
    ).sort((a, b) => compareIdsForLockOrder(a.id, b.id));

    const marketOf = (storeId: ID, currencyCode: string): ID | null => {
        const store = stores.find(s => idsAreEqual(s.id, storeId));
        const inCurrency = markets.filter(
            m => idsAreEqual(m.storeId, storeId) && m.currencyCode === currencyCode,
        );
        return (inCurrency.find(m => idsAreEqual(m.id, store?.defaultMarketId)) ?? inCurrency[0])?.id ?? null;
    };
    const withoutMarket = new Map<string, OrdersWithoutMarket>();
    const lineSellerChannelsSql = await getLineSellerChannelsSql(sql);
    const isNotSellerOrder = `(${esc('type')} <> :sellerType OR ${esc('aggregateOrderId')} IS NULL)`;
    let migrated = 0;
    let lastId: ID | undefined;
    for (;;) {
        // By id, so that an Order which still gets no Market is not read again
        const after = lastId == null ? '' : `AND ${esc('id')} > :lastId`;
        const orders = await sql.rows<{ id: ID; currencyCode: string }>(
            `SELECT ${esc('id')}, ${esc('currencyCode')} FROM ${tbl('order')}
             WHERE (${esc('storeId')} IS NULL OR ${esc('marketId')} IS NULL) AND ${isNotSellerOrder} ${after}
             ORDER BY ${esc('id')} LIMIT ${BATCH_SIZE}`,
            { lastId, sellerType: SELLER_ORDER_TYPE },
        );
        if (!orders.length) {
            break;
        }
        lastId = orders[orders.length - 1].id;
        const orderIds = orders.map(o => o.id);
        const assignments = await sql.rows<{ orderId: ID; channelId: ID }>(
            `SELECT ${esc('orderId')}, ${esc('channelId')} FROM ${tbl('order_channels_channel')}
             WHERE ${esc('orderId')} IN (:...orderIds)`,
            { orderIds },
        );
        const sellerChannels = await sql.rows<{ orderId: ID; sellerChannelId: ID }>(lineSellerChannelsSql, {
            orderIds,
        });
        // The Orders of each Store, Market and SalesChannel, written with one statement each
        const groups = new Map<
            string,
            { storeId: ID; marketId: ID | null; salesChannelId: ID | null; ids: ID[] }
        >();
        for (const order of orders) {
            const channelId = chooseOrderChannel(
                assignments.filter(a => idsAreEqual(a.orderId, order.id)).map(a => a.channelId),
                defaultChannel.id,
                sellerChannels.filter(s => idsAreEqual(s.orderId, order.id)).map(s => s.sellerChannelId),
            );
            const storeId = storeIdOfChannel(channelId);
            const marketId = marketOf(storeId, order.currencyCode);
            const salesChannelId = salesChannels.find(s => idsAreEqual(s.storeId, storeId))?.id ?? null;
            if (marketId == null) {
                const missingKey = `${String(storeId)}:${order.currencyCode}`;
                const entry = withoutMarket.get(missingKey) ?? {
                    storeId,
                    currencyCode: order.currencyCode,
                    orderCount: 0,
                };
                entry.orderCount++;
                withoutMarket.set(missingKey, entry);
            } else {
                // An Order without a Market is read again on the next run, so it isn't counted here
                migrated++;
            }
            const key = `${String(storeId)}:${String(marketId)}:${String(salesChannelId)}`;
            const group = groups.get(key) ?? { storeId, marketId, salesChannelId, ids: [] };
            group.ids.push(order.id);
            groups.set(key, group);
        }
        for (const group of groups.values()) {
            await sql.run(
                `UPDATE ${tbl('order')} SET ${esc('storeId')} = :storeId, ${esc('marketId')} = :marketId,
                 ${esc('salesChannelId')} = :salesChannelId WHERE ${esc('id')} IN (:...ids)`,
                group,
            );
        }
    }
    const sellerOrders = await migrateSellerOrdersToAggregateScope(sql);
    migrated += sellerOrders;
    Logger.info(
        `Gave ${migrated} Order(s) their Store, Market and SalesChannel, ${sellerOrders} of them seller Orders.`,
    );
    for (const entry of withoutMarket.values()) {
        Logger.warn(
            `${entry.orderCount} Order(s) of Store ${String(entry.storeId)} in ${entry.currencyCode} have no Market: ` +
                'the Store has no Market in that currency. Create one and run migrateOrdersToStores() again.',
        );
    }
    const withoutStore = await countOrdersWithoutStore(queryRunner);
    if (withoutStore) {
        Logger.warn(
            `${withoutStore} Order(s) have no Store. Give them a Store before removeLegacyChannelTables(), ` +
                'which refuses to drop the v3 tables while there are any.',
        );
    }
    return { migrated, withoutMarket: [...withoutMarket.values()], sellerOrders, withoutStore };
}

async function countOrdersWithoutStore(queryRunner: QueryRunner): Promise<number> {
    const sql = new MigrationSql(queryRunner);
    if (!(await sql.columns('order')).includes('storeId')) {
        return 0;
    }
    const [{ n }] = await sql.rows<{ n: number | string }>(
        `SELECT COUNT(*) AS ${sql.esc('n')} FROM ${sql.tbl('order')} WHERE ${sql.esc('storeId')} IS NULL`,
    );
    return Number(n);
}

/**
 * Throws while an Order has no Store: the v3 tables, from which {@link migrateOrdersToStores}
 * reads the Store of an Order, must not be dropped before.
 *
 * @internal
 */
export async function assertEveryOrderHasStore(queryRunner: QueryRunner): Promise<void> {
    const withoutStore = await countOrdersWithoutStore(queryRunner);
    if (withoutStore) {
        throw new Error(
            `removeLegacyChannelTables: ${withoutStore} Order(s) have no Store. Give them a Store, then call ` +
                'it again: migrateOrdersToStores() reads the Store of an Order from the v3 tables it drops.',
        );
    }
}

/**
 * Makes `order.storeId` NOT NULL, as the Order entity declares it. Throws while an Order has no
 * Store, see {@link assertEveryOrderHasStore}.
 *
 * @internal
 */
export async function requireOrderStores(queryRunner: QueryRunner): Promise<void> {
    await assertEveryOrderHasStore(queryRunner);
    const metadata = queryRunner.connection.getMetadata(Order);
    const column = metadata.findColumnWithPropertyName('storeId');
    const table = await queryRunner.getTable(metadata.tablePath);
    const oldColumn = column && table?.findColumnByName(column.databaseName);
    if (column && table && oldColumn?.isNullable && !column.isNullable) {
        const newColumn = new TableColumn(
            TableUtils.createTableColumnOptions(column, queryRunner.connection.driver),
        );
        await withSqliteForeignKeysOff(queryRunner, () =>
            queryRunner.changeColumn(table, oldColumn, newColumn),
        );
    }
}

/**
 * Refuses to start while `order.storeId` is missing, or while it is nullable once the v3 tables
 * are gone. Between {@link migrateOrdersToStores}, in `migrateChannelsFromV3()`, and
 * `removeLegacyChannelTables()`, v3 servers may still run and place Orders without a Store, so
 * the column is nullable: then it warns about the Orders without a Store, which
 * `removeLegacyChannelTables()` gives theirs.
 *
 * @internal
 */
export async function assertOrderStoresMigrated(
    queryRunner: QueryRunner,
    log: { warn: (message: string) => void },
): Promise<void> {
    const metadata = queryRunner.connection.getMetadata(Order);
    const column = metadata.findColumnWithPropertyName('storeId');
    const table = await queryRunner.getTable(metadata.tablePath);
    if (!column || !table) {
        // An empty database, which synchronize or the first migration creates
        return;
    }
    const storeColumn = table.findColumnByName(column.databaseName);
    if (!storeColumn) {
        throw new V4DataMigrationRefusal(
            `The ${metadata.tablePath} table has no ${column.databaseName} column. Generate the v4 migration ` +
                'with `vendure migrate generate <name>` against this database, and run it.',
        );
    }
    if (!storeColumn.isNullable) {
        return;
    }
    const withoutStore = await countOrdersWithoutStore(queryRunner);
    if (await new MigrationSql(queryRunner).hasTable('order_channels_channel')) {
        if (withoutStore) {
            log.warn(
                `${withoutStore} Order(s) have no Store yet, such as those which v3 servers placed since ` +
                    'migrateChannelsFromV3(). Once the last v3 server has stopped, run removeLegacyChannelTables(): ' +
                    'it gives them their Store and makes order.storeId NOT NULL.',
            );
        }
        return;
    }
    throw new V4DataMigrationRefusal(
        `order.storeId is nullable${withoutStore ? `, and ${withoutStore} Order(s) have no Store` : ''}, ` +
            'but the v3 tables from which migrateOrdersToStores() reads their Store are gone. Give every ' +
            'Order a Store and make the column NOT NULL.',
    );
}

/**
 * Runs `fn` with the `storeId` column of the Order entity declared nullable while the database
 * lacks it, or has it nullable and still has the v3 `order_channels_channel` table. The v4 schema
 * migration must add it nullable to a v3 database, {@link migrateOrdersToStores} fills it, and
 * `removeLegacyChannelTables()` makes it NOT NULL, so a migration generated in between must not
 * change it. Once the v3 tables are gone, a nullable column is left to the generated migration,
 * as {@link assertOrderStoresMigrated} refuses to start with it. `fn` is told whether the column
 * is added. The metadata is restored afterwards.
 *
 * @internal
 */
export async function withPendingOrderStoreColumnNullable<T>(
    dataSource: DataSource,
    fn: (columnAdded: boolean) => Promise<T>,
): Promise<T> {
    const metadata = dataSource.getMetadata(Order);
    const column = metadata.findColumnWithPropertyName('storeId');
    const queryRunner = dataSource.createQueryRunner();
    let state: 'missing' | 'nullable' | 'required' = 'required';
    try {
        const table = column ? await queryRunner.getTable(metadata.tablePath) : undefined;
        if (column && table) {
            const existing = table.findColumnByName(column.databaseName);
            state = !existing ? 'missing' : existing.isNullable ? 'nullable' : 'required';
            if (
                state === 'nullable' &&
                !(await new MigrationSql(queryRunner).hasTable('order_channels_channel'))
            ) {
                state = 'required';
            }
        }
    } finally {
        await queryRunner.release();
    }
    if (!column || state === 'required') {
        return fn(false);
    }
    const saved = column.isNullable;
    column.isNullable = true;
    try {
        return await fn(state === 'missing');
    } finally {
        column.isNullable = saved;
    }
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
    const nonDefault = sorted.filter(id => !idsAreEqual(id, defaultChannelId));
    return (
        nonDefault.find(id => !sellerChannelIds.some(s => idsAreEqual(s, id))) ??
        nonDefault[0] ??
        defaultChannelId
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
                    assignments.filter(a => idsAreEqual(a.orderId, order.id)).map(a => a.channelId),
                    defaultChannelId,
                    sellerChannels.filter(s => idsAreEqual(s.orderId, order.id)).map(s => s.sellerChannelId),
                ),
            );
            const count = counts.get(channelId) ?? { orders: 0, sellerOrders: 0 };
            count.orders += 1;
            count.sellerOrders += Number(
                sellerOrders.find(s => idsAreEqual(s.aggregateOrderId, order.id))?.n ?? 0,
            );
            counts.set(channelId, count);
        }
    }
    return counts;
}

/**
 * Gives each seller Order the Store, Market and SalesChannel of its aggregate Order. One whose
 * aggregate Order has no Store or Market yet is left, and is migrated by the next run.
 */
async function migrateSellerOrdersToAggregateScope(sql: MigrationSql): Promise<number> {
    const { esc, tbl } = sql;
    let migrated = 0;
    let lastId: ID | undefined;
    for (;;) {
        const after = lastId == null ? '' : `AND o.${esc('id')} > :lastId`;
        const orders = await sql.rows<{ id: ID; storeId: ID; marketId: ID; salesChannelId: ID | null }>(
            `SELECT o.${esc('id')} AS ${esc('id')}, a.${esc('storeId')} AS ${esc('storeId')},
                    a.${esc('marketId')} AS ${esc('marketId')}, a.${esc('salesChannelId')} AS ${esc('salesChannelId')}
             FROM ${tbl('order')} o INNER JOIN ${tbl('order')} a ON a.${esc('id')} = o.${esc('aggregateOrderId')}
             WHERE o.${esc('type')} = :sellerType AND (o.${esc('storeId')} IS NULL OR o.${esc('marketId')} IS NULL)
               AND a.${esc('storeId')} IS NOT NULL AND a.${esc('marketId')} IS NOT NULL ${after}
             ORDER BY o.${esc('id')} LIMIT ${BATCH_SIZE}`,
            { lastId, sellerType: SELLER_ORDER_TYPE },
        );
        if (!orders.length) {
            return migrated;
        }
        lastId = orders[orders.length - 1].id;
        const groups = new Map<string, { storeId: ID; marketId: ID; salesChannelId: ID | null; ids: ID[] }>();
        for (const { id, storeId, marketId, salesChannelId } of orders) {
            const key = `${String(storeId)}:${String(marketId)}:${String(salesChannelId)}`;
            const group = groups.get(key) ?? { storeId, marketId, salesChannelId, ids: [] };
            group.ids.push(id);
            groups.set(key, group);
        }
        for (const group of groups.values()) {
            await sql.run(
                `UPDATE ${tbl('order')} SET ${esc('storeId')} = :storeId, ${esc('marketId')} = :marketId,
                 ${esc('salesChannelId')} = :salesChannelId WHERE ${esc('id')} IN (:...ids)`,
                group,
            );
        }
        migrated += orders.length;
    }
}
