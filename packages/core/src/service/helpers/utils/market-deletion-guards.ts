import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { findPaymentMethodsRestrictedTo } from '../payment-method-restrictions/find-payment-methods-restricted-to';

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
 * Shared by {@link MarketService.delete} and {@link StoreService.deleteMarketsOfRemovedCurrencies}
 * so removing a currency on a Store cannot bypass the restrictions that Market deletion checks.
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

    for (const [marketId, paymentMethods] of await findPaymentMethodsRestrictedTo(
        connection,
        ctx,
        'markets',
        marketIds,
    )) {
        const entry = result.get(marketId);
        if (entry) {
            entry.paymentMethods = paymentMethods;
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
