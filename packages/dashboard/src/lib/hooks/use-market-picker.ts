import { api } from '@/vdb/graphql/api.js';
import { storeMarketsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useQuery } from '@tanstack/react-query';

/**
 * @description
 * The Markets of the active Store and the means to pick one, without rendering. `isVisible` is
 * true only when the Store has more than one Market.
 *
 * @docsCategory hooks
 * @docsPage useMarketPicker
 * @since 4.0.0
 */
export function useMarketPicker() {
    const { scope, market, setMarket } = useScope();
    const storeId = scope?.storeId;
    const { data } = useQuery({
        queryKey: ['storeMarkets', storeId],
        queryFn: () => api.query(storeMarketsDocument, { id: storeId as string }),
        enabled: !!storeId,
        // The Markets of one Store must not show while another Store's load
        placeholderData: undefined,
    });
    const markets = data?.store?.markets.items ?? [];
    return {
        markets,
        activeMarketCode: scope?.marketCode ?? market?.code,
        setMarket,
        isVisible: markets.length > 1,
    };
}
