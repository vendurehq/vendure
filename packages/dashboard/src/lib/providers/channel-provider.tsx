import { api } from '@/vdb/graphql/api.js';
import { graphql, ResultOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { ScopeStore } from '@/vdb/providers/scope-provider.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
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
     * The Channels of the Stores loaded so far from the paged list of the Stores the
     * administrator covers (see `stores` of {@link useScope}).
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
    const { scope, market, stores, setScope, refresh, isLoading: isScopeLoading } = useScope();
    const isSellerScope = scope?.kind === 'SELLER';

    // TODO(v4-channels P11-2): activeChannel goes with Channel; the Store, Market and SalesChannel of useScope() replace it.
    const { data: activeChannelData, isLoading: isActiveChannelLoading } = useQuery({
        queryKey: ['activeChannel', getScopeKey(scope), isAuthenticated],
        queryFn: () => api.query(activeChannelDocument),
        retry: false,
        enabled: isAuthenticated && !!scope && !isSellerScope,
    });

    const channels = React.useMemo(() => stores.items.map(storeToChannel), [stores.items]);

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
        } as ActiveChannel;
    }, [activeChannelData, isSellerScope, market]);

    const setActiveChannel = React.useCallback(
        (channelId: string) => setScope({ kind: 'STORE', storeId: channelId }),
        [setScope],
    );

    const contextValue: ChannelContext = React.useMemo(
        () => ({
            channels,
            activeChannel,
            isLoading: isScopeLoading || isActiveChannelLoading,
            setActiveChannel,
            refreshChannels: refresh,
        }),
        [channels, activeChannel, isScopeLoading, isActiveChannelLoading, setActiveChannel, refresh],
    );

    return <ChannelContext.Provider value={contextValue}>{children}</ChannelContext.Provider>;
}
