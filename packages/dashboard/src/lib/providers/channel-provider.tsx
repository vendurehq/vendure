import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, ResultOf } from '@/vdb/graphql/graphql.js';
import { scopeStoresDocument } from '@/vdb/graphql/scope.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { CHANNEL_ADAPTER_STORES_QUERY_KEY, type ScopeStore } from '@/vdb/providers/scope-provider.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

// Define the channel fragment for reuse
const channelFragment = graphql(`
    fragment ChannelInfo on Channel {
        id
        code
        token
        defaultLanguageCode
        defaultCurrencyCode
        pricesIncludeTax
        availableLanguageCodes
        availableCurrencyCodes
    }
`);

// Query to get all available channels and the active channel
const activeChannelDocument = graphql(
    `
        query ChannelInformation {
            activeChannel {
                ...ChannelInfo
                defaultTaxZone {
                    id
                }
            }
        }
    `,
    [channelFragment],
);

// Define the type for a channel
type ActiveChannel = ResultOf<typeof activeChannelDocument>['activeChannel'];
export type Channel = ResultOf<typeof channelFragment>;

/**
 * Simplified channel type with only the basic fields (id, code, token)
 * Used in components that don't need the full channel information
 */
export type SimpleChannel = Pick<Channel, 'id' | 'code' | 'token'>;

/**
 * @description
 * Provides information about the active channel, and the means to set a new
 * active channel.
 *
 * Since 4.0.0, it is an adapter of the {@link ScopeContextValue}: see {@link ChannelProvider}.
 *
 * @deprecated Use {@link useScope}. Removed with Channel.
 *
 * @docsCategory hooks
 * @docsPage useChannel
 * @since 3.3.0
 */
export interface ChannelContext {
    /**
     * @description
     * Whether the channels are loading.
     */
    isLoading: boolean;
    /**
     * @description
     * The Channels of the Stores the administrator covers, up to 1000
     * ({@link CHANNEL_ADAPTER_STORE_LIMIT}). For a longer list, use the paged `stores` of
     * {@link useScope}.
     */
    channels: Channel[];
    /**
     * @description
     * The active channel.
     */
    activeChannel: ActiveChannel | undefined;
    /**
     * @description
     * The function to set the active channel. Sets the scope of the Channel's Store.
     */
    setActiveChannel: (channelId: string) => void;
    /**
     * @description
     * The function to refresh the channels.
     */
    refreshChannels: () => void;
    /**
     * @description
     * The error of loading `channels`, if it failed.
     *
     * @since 4.0.0
     */
    channelsError?: Error | null;
}

// Create the context
export const ChannelContext = React.createContext<ChannelContext | undefined>(undefined);

/**
 * The Channel fields of a Store and its default Market, for the `channels` of the context.
 */
function storeToChannel(store: ScopeStore): Channel {
    const market = store.defaultMarket;
    return {
        id: store.id,
        code: store.code,
        token: store.defaultSalesChannel.token,
        defaultLanguageCode: store.defaultLanguageCode,
        defaultCurrencyCode: market.currencyCode,
        pricesIncludeTax: market.pricesIncludeTax,
        availableLanguageCodes: market.availableLanguageCodes,
        availableCurrencyCodes: [market.currencyCode],
    } as Channel;
}

/**
 * The most Stores the adapter loads for `channels`. An install with more should use the paged
 * `stores` of {@link useScope}.
 */
export const CHANNEL_ADAPTER_STORE_LIMIT = 1000;

type StorePage = { items: ScopeStore[]; totalItems: number };

/**
 * Loads up to {@link CHANNEL_ADAPTER_STORE_LIMIT} Stores. The first page has no `take`, so the
 * server returns as many as its `adminListQueryLimit` allows, and the next pages are of that size.
 */
export async function loadAllStores(
    fetchPage: (skip: number, take: number | undefined) => Promise<StorePage>,
): Promise<ScopeStore[]> {
    const first = await fetchPage(0, undefined);
    const items = [...first.items];
    const pageSize = first.items.length;
    const wanted = Math.min(first.totalItems, CHANNEL_ADAPTER_STORE_LIMIT);
    while (pageSize > 0 && items.length < wanted) {
        const page = await fetchPage(items.length, Math.min(pageSize, wanted - items.length));
        if (!page.items.length) {
            break;
        }
        items.push(...page.items);
    }
    return items.slice(0, CHANNEL_ADAPTER_STORE_LIMIT);
}

function fetchStorePage(skip: number, take: number | undefined): Promise<StorePage> {
    return api
        .query(scopeStoresDocument, { options: { skip, take, sort: { id: 'ASC' } } }, WITHOUT_SCOPE_HEADERS)
        .then(result => result.stores);
}

/**
 * @description
 * Provides the {@link ChannelContext} on top of the {@link ScopeProvider}, for code written
 * before 4.0.0. The active Channel is the Channel of the active Store, which has the Store's id.
 * Its currency, tax and language fields are those of the active Market, so a Market picked in
 * the Store applies to them. A Seller scope has no active Channel.
 *
 * @deprecated Use {@link useScope}. Removed with Channel.
 */
export function ChannelProvider({ children }: Readonly<{ children: React.ReactNode }>) {
    const { isAuthenticated } = useAuth();
    const { scope, market, setScope, refresh: refreshScope, isLoading: isScopeLoading } = useScope();
    const queryClient = useQueryClient();
    const isSellerScope = scope?.kind === 'SELLER';

    // TODO(v4-channels P11-2): activeChannel goes with Channel; the Store, Market and SalesChannel of useScope() replace it.
    const { data: activeChannelData, isLoading: isActiveChannelLoading } = useQuery({
        queryKey: ['activeChannel', getScopeKey(scope), isAuthenticated],
        queryFn: () => api.query(activeChannelDocument),
        retry: false,
        enabled: isAuthenticated && !!scope && !isSellerScope,
    });

    // Callers written before 4.0.0 treat `channels` as the full list, so the adapter loads every
    // page of the Stores in its own query, apart from the scope state's paged and searchable list.
    // The list doesn't depend on the scope, so it is kept across scope changes (see
    // QUERY_KEYS_KEPT_ON_SCOPE_CHANGE) and only reloaded by refreshChannels().
    const { data: allStores, error: channelsError } = useQuery({
        queryKey: [CHANNEL_ADAPTER_STORES_QUERY_KEY, isAuthenticated],
        queryFn: () => loadAllStores(fetchStorePage),
        retry: 1,
        staleTime: Infinity,
        enabled: isAuthenticated,
    });
    const channels = React.useMemo(() => (allStores ?? []).map(storeToChannel), [allStores]);

    const activeChannel = React.useMemo<ActiveChannel | undefined>(() => {
        const channel = activeChannelData?.activeChannel;
        if (!channel || isSellerScope) {
            return undefined;
        }
        if (!market) {
            return channel;
        }
        return {
            ...channel,
            defaultCurrencyCode: market.currencyCode,
            pricesIncludeTax: market.pricesIncludeTax,
            defaultLanguageCode: market.defaultLanguageCode,
            availableLanguageCodes: market.availableLanguageCodes,
            // A Market has one currency, as the Channels of `channels` have
            availableCurrencyCodes: [market.currencyCode],
        } as ActiveChannel;
    }, [activeChannelData, isSellerScope, market]);

    const setActiveChannel = React.useCallback(
        (channelId: string) => setScope({ kind: 'STORE', storeId: channelId }),
        [setScope],
    );

    const refreshChannels = React.useCallback(() => {
        refreshScope();
        void queryClient.invalidateQueries({ queryKey: [CHANNEL_ADAPTER_STORES_QUERY_KEY] });
        void queryClient.invalidateQueries({ queryKey: ['activeChannel'] });
    }, [refreshScope, queryClient]);

    const contextValue: ChannelContext = React.useMemo(
        () => ({
            channels,
            activeChannel,
            isLoading: isScopeLoading || isActiveChannelLoading,
            setActiveChannel,
            refreshChannels,
            channelsError,
        }),
        [
            channels,
            activeChannel,
            isScopeLoading,
            isActiveChannelLoading,
            setActiveChannel,
            refreshChannels,
            channelsError,
        ],
    );

    return <ChannelContext.Provider value={contextValue}>{children}</ChannelContext.Provider>;
}
