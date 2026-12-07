import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { marketListQuery } from '../../_markets/markets.graphql.js';
import { salesChannelListQuery } from '../../_sales-channels/sales-channels.graphql.js';

/**
 * A Store has a handful of Markets and SalesChannels, so its page lists them on one page.
 */
const STORE_SETTINGS_LIST_SIZE = 100;

/**
 * The Markets of a Store, for the Store page.
 */
export function useStoreMarkets(storeId: string) {
    return useQuery({
        // Not 'storeMarkets': the Market picker caches another shape under that key
        queryKey: ['storePageMarkets', storeId],
        queryFn: () =>
            api.query(marketListQuery, {
                storeId,
                options: { take: STORE_SETTINGS_LIST_SIZE, sort: { code: 'ASC' } },
            }),
        select: data => data.markets,
        enabled: !!storeId,
        placeholderData: undefined,
    });
}

/**
 * The SalesChannels of a Store, for the Store page.
 */
export function useStoreSalesChannels(storeId: string) {
    return useQuery({
        queryKey: ['storePageSalesChannels', storeId],
        queryFn: () =>
            api.query(salesChannelListQuery, {
                storeId,
                options: { take: STORE_SETTINGS_LIST_SIZE, sort: { code: 'ASC' } },
            }),
        select: data => data.salesChannels,
        enabled: !!storeId,
        placeholderData: undefined,
    });
}
