import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';
import { StockLocationService } from '../../services/stock-location.service';
import { isInStockLocationList } from '../utils/stock-location-list';

import {
    adminToolPath,
    inStore,
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

export const noStockLocation = defineError<{ store: Store }>({
    code: 'store.no-stock-location',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store }) =>
        `Store "${store.code}" has no stock location, so stock cannot be allocated to its orders.`,
    fix: () => [
        {
            path: adminToolPath('create_stock_location'),
            input: { input: { name: 'Default stock location' } },
            description: 'Create a stock location in the active store.',
        },
    ],
});

/** The Store has a stock location assigned. */
export async function checkStockLocations(
    input: StoreReadinessInput,
    stockLocationService: StockLocationService,
): Promise<StoreReadinessFinding[]> {
    const { ctx, store } = input;
    const { totalItems } = await stockLocationService.findAll(ctx, { take: 1 });
    if (totalItems > 0) {
        return [];
    }
    const finding = toFinding(
        noStockLocation,
        StoreReadinessSeverity.ERROR,
        { store },
        { storeId: store.id, dashboardUrl: '/stock-locations' },
    );
    return [{ ...finding, fixes: inStore(input, finding.fixes) }];
}

export const noMarketStockLocation = defineError<{ store: Store; market: Market }>({
    code: 'store.market.no-stock-location',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, market }) =>
        `Market "${market.code}" of store "${store.code}" lists only stock locations which the ` +
        `store does not have, so stock cannot be allocated to its orders. Change its ` +
        `"stockLocationIds" with the updateMarket mutation, or add a listed location to the store.`,
});

/**
 * Each Market which narrows the stock locations still has one of the Store's. A Store with no
 * stock location at all is reported by {@link checkStockLocations}.
 */
export async function checkMarketStockLocations(
    { ctx, store, storeId, markets }: StoreReadinessInput,
    stockLocationService: StockLocationService,
): Promise<StoreReadinessFinding[]> {
    const narrowed = markets.filter(market => market.stockLocations.length > 0);
    if (narrowed.length === 0) {
        return [];
    }
    const storeLocationIds = await stockLocationService.getStoreStockLocationIds(ctx, storeId);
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
                { store, market },
                { storeId: store.id },
            ),
        );
}

export const noSalesChannelStockLocation = defineError<{
    store: Store;
    salesChannel: SalesChannel;
    market: Market;
}>({
    code: 'store.sales-channel.no-stock-location',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, salesChannel, market }) =>
        `SalesChannel "${salesChannel.code}" of store "${store.code}" lists no stock location ` +
        `which serves its Market "${market.code}", so stock cannot be allocated to its orders there. ` +
        `Change its "stockLocationIds" with the updateSalesChannel mutation.`,
});

/**
 * Each SalesChannel which narrows the stock locations still has one of the Store's for each Market
 * it allows, within that Market's own list. A Market which has none on its own is reported by
 * {@link checkMarketStockLocations}.
 */
export async function checkSalesChannelStockLocations(
    { ctx, store, storeId, markets }: StoreReadinessInput,
    {
        connection,
        stockLocationService,
    }: { connection: TransactionalConnection; stockLocationService: StockLocationService },
): Promise<StoreReadinessFinding[]> {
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
    const findings: StoreReadinessFinding[] = [];
    for (const salesChannel of narrowed) {
        const allowed = salesChannel.allowedMarkets.length
            ? markets.filter(market => salesChannel.allowedMarkets.some(m => idsAreEqual(m.id, market.id)))
            : markets;
        for (const market of allowed) {
            const marketIds = storeLocationIds.filter(id => isInStockLocationList(market.stockLocations, id));
            if (
                marketIds.length &&
                !marketIds.some(id => isInStockLocationList(salesChannel.stockLocations, id))
            ) {
                findings.push(
                    toFinding(
                        noSalesChannelStockLocation,
                        StoreReadinessSeverity.ERROR,
                        { store, salesChannel, market },
                        { storeId: store.id },
                    ),
                );
            }
        }
    }
    return findings;
}
