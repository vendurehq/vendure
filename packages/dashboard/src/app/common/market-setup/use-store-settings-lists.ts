import { usePagedList } from '@/vdb/hooks/use-paged-list.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

import {
    salesChannelMarketOptionsQuery,
    storeMarketsQuery,
    storeSalesChannelsQuery,
} from '../../routes/_authenticated/_stores/stores.graphql.js';
import { isStoreInScope } from '../store-settings-page/settings-page-store.js';

type ApiClient = ReturnType<typeof useScopedApi>;

/** True when the Markets and SalesChannels of the Store can be read in the scope. A Seller has none. */
export function isStoreSettingsScope(scope: DashboardScope | undefined, storeId: string): boolean {
    return isStoreInScope(scope, storeId) && scope?.kind !== 'SELLER';
}

function useStoreSettingsList<T extends { id: string }>(
    key: string,
    storeId: string,
    permissions: string[],
    fetchPage: (
        client: ApiClient,
        options: { skip: number; take: number; sort: { code: 'ASC' } },
    ) => Promise<{
        items: T[];
        totalItems: number;
    }>,
    take = 10,
) {
    const { scope } = useScope();
    // The page's scope, such as the global scope of a SalesChannel page while the Dashboard works
    // in another Store
    const scopedApi = useScopedApi();
    const { permissionsLoaded, hasPermissions } = usePermissions();
    const inScope = isStoreSettingsScope(scope, storeId);
    const enabled = !!storeId && inScope && permissionsLoaded && hasPermissions(permissions);
    // The key names the Store, so another Store's rows are never shown while its own load.
    const query = usePagedList<T>(
        [key, storeId, scope, enabled],
        (skip: number) => fetchPage(scopedApi, { skip, take, sort: { code: 'ASC' } }),
        enabled,
        '',
        { keepPreviousItems: false },
    );

    const canRead = enabled && !isForbiddenError(query.error);
    const failed = !!query.error;
    // A concurrent edit can move a row across pages. Don't count it twice or
    // conclude that a Market has no channel from an incomplete result.
    const items = canRead && !failed ? [...new Map(query.items.map(row => [row.id, row])).values()] : [];
    const total =
        canRead && !failed && (query.isSettled || query.items.length > 0) ? query.totalItems : undefined;
    return {
        items,
        total,
        complete: query.isSettled && items.length === total,
        canRead,
        loading: !permissionsLoaded || !scope || (canRead && query.isLoading),
        error: query.error,
        retry: query.retry,
        hasMore: canRead && query.hasNextPage,
        fetching: canRead && query.isFetching,
        loadMore: query.fetchNextPage,
    };
}

export function useChannelMarketOptions(storeId: string) {
    return useStoreSettingsList(
        'channelMarketOptions',
        storeId,
        [],
        async (client, options) => {
            const { store } = await client.query(salesChannelMarketOptionsQuery, { id: storeId, options });
            if (!store) {
                throw new Error('Store not found');
            }
            return store.markets;
        },
        100,
    );
}

export function useStoreMarkets(storeId: string) {
    return useStoreSettingsList(
        'storePageMarkets',
        storeId,
        ['ReadSettings', 'ReadMarket'],
        async (client, options) => (await client.query(storeMarketsQuery, { storeId, options })).markets,
    );
}

export function useStoreSalesChannels(storeId: string) {
    return useStoreSettingsList(
        'storePageSalesChannels',
        storeId,
        ['ReadSettings', 'ReadSalesChannel'],
        async (client, options) => {
            const { salesChannels, store } = await client.query(storeSalesChannelsQuery, {
                storeId,
                options,
            });
            return {
                ...salesChannels,
                items: salesChannels.items.map(channel => ({
                    ...channel,
                    isDefault: channel.id === store?.defaultSalesChannel.id,
                })),
            };
        },
    );
}
