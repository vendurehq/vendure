import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { PaymentMethod } from '../../../entity/payment-method/payment-method.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';

/**
 * Entities which prevent a Market from being deleted: SalesChannels whose default or allowed
 * Market it is, PaymentMethods restricted to it (deleting it via CASCADE would widen them to
 * every Market), and Orders priced in it.
 *
 * @internal
 */
export interface MarketDeletionBlockers {
    salesChannels: Array<{ id: ID; code: string }>;
    paymentMethods: Array<{ id: ID; code: string }>;
    hasOrders: boolean;
}

/**
 * Finds the Market ids among `marketIds` which have at least one Order.
 *
 * @internal
 */
export async function findMarketIdsWithOrders(
    connection: TransactionalConnection,
    ctx: RequestContext,
    marketIds: ID[],
): Promise<ID[]> {
    if (!marketIds.length) {
        return [];
    }
    const orderRows = await connection
        .getRepository(ctx, Order)
        .createQueryBuilder('order')
        .select('order.marketId', 'marketId')
        .where('order.marketId IN (:...marketIds)', { marketIds })
        .distinct(true)
        .getRawMany<{ marketId: ID }>();
    return orderRows.map(row => row.marketId);
}

/**
 * Finds the SalesChannels, PaymentMethods and Orders blocking deletion of each given Market id.
 * Shared by {@link MarketService.delete} and {@link ChannelService.deleteMarketsOfRemovedCurrencies}
 * so removing a currency on a Channel cannot bypass the restrictions that Market deletion checks.
 *
 * @internal
 */
export async function findMarketsDeletionBlockers(
    connection: TransactionalConnection,
    ctx: RequestContext,
    marketIds: ID[],
): Promise<Map<string, MarketDeletionBlockers>> {
    const result = new Map<string, MarketDeletionBlockers>();
    for (const id of marketIds) {
        result.set(String(id), { salesChannels: [], paymentMethods: [], hasOrders: false });
    }
    if (!marketIds.length) {
        return result;
    }

    // Removing a SalesChannel's default or allowed Market would leave it without a default or
    // silently widen its allowed Markets to every Market of the Store.
    const salesChannelRows = await connection
        .getRepository(ctx, SalesChannel)
        .createQueryBuilder('salesChannel')
        .leftJoin('salesChannel.allowedMarkets', 'allowedMarket')
        .select('salesChannel.id', 'id')
        .addSelect('salesChannel.code', 'code')
        .addSelect('salesChannel.defaultMarketId', 'defaultMarketId')
        .addSelect('allowedMarket.id', 'allowedMarketId')
        .where('salesChannel.defaultMarketId IN (:...marketIds)', { marketIds })
        .orWhere('allowedMarket.id IN (:...marketIds)', { marketIds })
        .getRawMany<{ id: ID; code: string; defaultMarketId: ID | null; allowedMarketId: ID | null }>();

    for (const row of salesChannelRows) {
        for (const marketId of [row.defaultMarketId, row.allowedMarketId]) {
            if (marketId == null) {
                continue;
            }
            const entry = result.get(String(marketId));
            if (entry && !entry.salesChannels.some(sc => idsAreEqual(sc.id, row.id))) {
                entry.salesChannels.push({ id: row.id, code: row.code });
            }
        }
    }

    // Deleting a Market referenced by a PaymentMethod would drop the join row via CASCADE and
    // silently widen the PaymentMethod to every Market of the Store.
    const paymentMethodRows = await connection
        .getRepository(ctx, PaymentMethod)
        .createQueryBuilder('paymentMethod')
        .innerJoin('paymentMethod.markets', 'market', 'market.id IN (:...marketIds)', { marketIds })
        .select('paymentMethod.id', 'id')
        .addSelect('paymentMethod.code', 'code')
        .addSelect('market.id', 'marketId')
        .getRawMany<{ id: ID; code: string; marketId: ID }>();

    for (const row of paymentMethodRows) {
        const entry = result.get(String(row.marketId));
        if (entry && !entry.paymentMethods.some(pm => idsAreEqual(pm.id, row.id))) {
            entry.paymentMethods.push({ id: row.id, code: row.code });
        }
    }

    for (const marketId of await findMarketIdsWithOrders(connection, ctx, marketIds)) {
        const entry = result.get(String(marketId));
        if (entry) {
            entry.hasOrders = true;
        }
    }

    return result;
}
