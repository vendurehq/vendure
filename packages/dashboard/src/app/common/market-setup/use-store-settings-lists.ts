import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { useInfiniteQuery } from '@tanstack/react-query';

import {
    salesChannelMarketOptionsQuery,
    storeMarketsQuery,
    storeSalesChannelsQuery,
} from '../../routes/_authenticated/_stores/stores.graphql.js';
import { isStoreInScope } from '../store-settings-page/settings-page-store.js';

type ApiClient = ReturnType<typeof useScopedApi>;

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
    const inScope = isStoreInScope(scope, storeId) && scope?.kind !== 'SELLER';
    const enabled = !!storeId && inScope && permissionsLoaded && hasPermissions(permissions);
    const query = useInfiniteQuery({
        queryKey: [key, storeId, scope, enabled],
        queryFn: ({ pageParam }) => fetchPage(scopedApi, { skip: pageParam, take, sort: { code: 'ASC' } }),
        initialPageParam: 0,
        getNextPageParam: (last, _pages, skip) => {
            const next = skip + last.items.length;
            return last.items.length && next < last.totalItems ? next : undefined;
        },
        enabled,
        placeholderData: undefined,
        retry: false,
    });

    const canRead = enabled && !isForbiddenError(query.error);
    const pages = canRead && !query.isError ? query.data?.pages : undefined;
    // A concurrent edit can move a row across pages. Don't count it twice or
    // conclude that a Market has no channel from an incomplete result.
    const rows = pages?.flatMap(page => page.items) ?? [];
    const items = [...new Map(rows.map(row => [row.id, row])).values()];
    const total = pages?.at(-1)?.totalItems;
    return {
        items,
        total,
        complete: query.isSuccess && !query.isFetching && items.length === total,
        canRead,
        loading: !permissionsLoaded || !scope || (canRead && query.isPending),
        error: query.error,
        retry: () => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()),
        hasMore: canRead && query.hasNextPage,
        fetching: canRead && query.isFetching,
        loadMore: () => void query.fetchNextPage(),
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
