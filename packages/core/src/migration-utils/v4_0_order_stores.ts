import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { getStoreIdOfChannel } from '../service/helpers/utils/owner-scope';
import { compareIdsForLockOrder } from '../service/helpers/utils/stock-lock-order';

import { MigrationSql } from './migration-sql';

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
}

const BATCH_SIZE = 500;

/**
 * @description
 * Gives each v3 Order its Store, Market and SalesChannel. Run it after `migrateChannelsToStores()`.
 *
 * In v3 an Order was assigned to the default Channel and to the Channel it was placed in. Its
 * Store is the Store of that Channel, leaving out the Channels of the sellers of its lines: the
 * default Channel's Store when it has no other, and the Channel with the lowest id when it has
 * several. A seller Order belongs to its seller's Channel. The Market is the Store's default
 * Market if it has the Order's currency, else the Store's first Market in that currency, and the
 * SalesChannel is the Store's first. An Order whose Store has no Market in its currency keeps a
 * `null` Market, and is listed in the result.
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
        { code: DEFAULT_CHANNEL_CODE },
    );
    const stores = await sql.rows<{ id: ID; defaultMarketId: ID | null }>(
        `SELECT ${esc('id')}, ${esc('defaultMarketId')} FROM ${tbl('store')}`,
    );
    if (!defaultChannel || !stores.some(s => idsAreEqual(s.id, getStoreIdOfChannel(defaultChannel.id)))) {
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
    let migrated = 0;
    let lastId: ID | undefined;
    for (;;) {
        // By id, so that an Order which still gets no Market is not read again
        const after = lastId == null ? '' : `AND ${esc('id')} > :lastId`;
        const orders = await sql.rows<{ id: ID; currencyCode: string }>(
            `SELECT ${esc('id')}, ${esc('currencyCode')} FROM ${tbl('order')}
             WHERE (${esc('storeId')} IS NULL OR ${esc('marketId')} IS NULL) ${after}
             ORDER BY ${esc('id')} LIMIT ${BATCH_SIZE}`,
            { lastId },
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
        const sellerChannels = await sql.rows<{ orderId: ID; sellerChannelId: ID }>(
            `SELECT DISTINCT ${esc('orderId')}, ${esc('sellerChannelId')} FROM ${tbl('order_line')}
             WHERE ${esc('orderId')} IN (:...orderIds) AND ${esc('sellerChannelId')} IS NOT NULL`,
            { orderIds },
        );
        // The Orders of each Store, Market and SalesChannel, written with one statement each
        const groups = new Map<
            string,
            { storeId: ID; marketId: ID | null; salesChannelId: ID | null; ids: ID[] }
        >();
        for (const order of orders) {
            const channelIds = assignments
                .filter(a => idsAreEqual(a.orderId, order.id))
                .map(a => a.channelId)
                .sort(compareIdsForLockOrder);
            const ownChannels = channelIds.filter(
                id =>
                    !idsAreEqual(id, defaultChannel.id) &&
                    !sellerChannels.some(
                        s => idsAreEqual(s.orderId, order.id) && idsAreEqual(s.sellerChannelId, id),
                    ),
            );
            // A seller Order is in its seller's Channel, which is also the Channel of its lines
            const channelId =
                ownChannels[0] ??
                channelIds.find(id => !idsAreEqual(id, defaultChannel.id)) ??
                defaultChannel.id;
            const storeId = getStoreIdOfChannel(channelId);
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
    Logger.info(`Gave ${migrated} Order(s) their Store, Market and SalesChannel.`);
    for (const entry of withoutMarket.values()) {
        Logger.warn(
            `${entry.orderCount} Order(s) of Store ${String(entry.storeId)} in ${entry.currencyCode} have no Market: ` +
                'the Store has no Market in that currency. Create one and run migrateOrdersToStores() again.',
        );
    }
    return { migrated, withoutMarket: [...withoutMarket.values()] };
}
