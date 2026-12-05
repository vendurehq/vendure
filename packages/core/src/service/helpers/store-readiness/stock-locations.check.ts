import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { ID } from '@vendure/common/lib/shared-types';

import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { StockLocationService } from '../../services/stock-location.service';
import { getStoreIdOfChannel } from '../utils/owner-scope';

import {
    adminToolPath,
    ChannelReadinessInput,
    inChannel,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

export const noStockLocation = defineError<{ channel: Channel }>({
    code: 'store.channel.no-stock-location',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel }) =>
        `Channel "${channel.code}" has no stock location, so stock cannot be allocated to its orders.`,
    fix: () => [
        {
            path: adminToolPath('create_stock_location'),
            input: { input: { name: 'Default stock location' } },
            description: 'Create a stock location in the active channel.',
        },
    ],
});

/** The Channel has a stock location assigned. */
export async function checkStockLocations(
    input: ChannelReadinessInput,
    stockLocationService: StockLocationService,
): Promise<StoreReadinessFinding[]> {
    const { ctx, channel } = input;
    const { totalItems } = await stockLocationService.findAll(ctx, { take: 1 });
    if (totalItems > 0) {
        return [];
    }
    const finding = toFinding(
        noStockLocation,
        StoreReadinessSeverity.ERROR,
        { channel },
        { channelId: channel.id, dashboardUrl: '/stock-locations' },
    );
    return [{ ...finding, fixes: inChannel(input, finding.fixes) }];
}

// TODO(v4-channels P11-2): add a fix entry once there is an update_market tool.
export const noMarketStockLocation = defineError<{ channel: Channel; market: Market }>({
    code: 'store.market.no-stock-location',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, market }) =>
        `Market "${market.code}" of channel "${channel.code}" lists only stock locations which the ` +
        `channel does not have, so stock cannot be allocated to its orders. Change its ` +
        `"stockLocationIds" with the updateMarket mutation, or assign a listed location to the channel.`,
});

/**
 * Each Market which narrows the stock locations still has one of the Store's. A Store with no
 * stock location at all is reported by {@link checkStockLocations}.
 */
export async function checkMarketStockLocations(
    { ctx, channel, markets }: ChannelReadinessInput,
    stockLocationService: StockLocationService,
): Promise<StoreReadinessFinding[]> {
    const narrowed = markets.filter(market => market.stockLocations.length > 0);
    if (narrowed.length === 0) {
        return [];
    }
    const storeLocationIds = await stockLocationService.getStoreStockLocationIds(
        ctx,
        getStoreIdOfChannel(channel.id),
    );
    if (storeLocationIds.length === 0) {
        return [];
    }
    return narrowed
        .filter(
            market =>
                !market.stockLocations.some(location =>
                    storeLocationIds.some(id => idsAreEqual(id, location.id)),
                ),
        )
        .map(market =>
            toFinding(
                noMarketStockLocation,
                StoreReadinessSeverity.ERROR,
                { channel, market },
                { channelId: channel.id },
            ),
        );
}

// TODO(v4-channels P11-2): add a fix entry once there is an update_sales_channel tool.
export const noSalesChannelStockLocation = defineError<{
    channel: Channel;
    salesChannel: SalesChannel;
    market: Market;
}>({
    code: 'store.sales-channel.no-stock-location',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, salesChannel, market }) =>
        `SalesChannel "${salesChannel.code}" of channel "${channel.code}" lists no stock location ` +
        `which serves its Market "${market.code}", so stock cannot be allocated to its orders there. ` +
        `Change its "stockLocationIds" with the updateSalesChannel mutation.`,
});

/**
 * Each SalesChannel which narrows the stock locations still has one of the Store's for each Market
 * it allows, within that Market's own list. A Market which has none on its own is reported by
 * {@link checkMarketStockLocations}.
 */
export async function checkSalesChannelStockLocations(
    { ctx, channel, markets }: ChannelReadinessInput,
    {
        connection,
        stockLocationService,
    }: { connection: TransactionalConnection; stockLocationService: StockLocationService },
): Promise<StoreReadinessFinding[]> {
    const storeId = getStoreIdOfChannel(channel.id);
    const salesChannels = await connection.getRepository(ctx, SalesChannel).find({
        where: { storeId },
        relations: { stockLocations: true, allowedMarkets: true },
        order: { code: 'ASC' },
    });
    const narrowed = salesChannels.filter(salesChannel => salesChannel.stockLocations.length > 0);
    if (narrowed.length === 0) {
        return [];
    }
    const storeLocationIds = await stockLocationService.getStoreStockLocationIds(ctx, storeId);
    if (storeLocationIds.length === 0) {
        return [];
    }
    const inList = (list: Array<{ id: ID }>, id: ID) =>
        !list.length || list.some(location => idsAreEqual(location.id, id));
    const findings: StoreReadinessFinding[] = [];
    for (const salesChannel of narrowed) {
        const allowed = salesChannel.allowedMarkets.length
            ? markets.filter(market => salesChannel.allowedMarkets.some(m => idsAreEqual(m.id, market.id)))
            : markets;
        for (const market of allowed) {
            const marketIds = storeLocationIds.filter(id => inList(market.stockLocations, id));
            if (marketIds.length && !marketIds.some(id => inList(salesChannel.stockLocations, id))) {
                findings.push(
                    toFinding(
                        noSalesChannelStockLocation,
                        StoreReadinessSeverity.ERROR,
                        { channel, salesChannel, market },
                        { channelId: channel.id },
                    ),
                );
            }
        }
    }
    return findings;
}
