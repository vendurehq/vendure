import { storeMarketsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';

/**
 * The most Markets the picker lists. A Store with more Markets shows the first ones by code.
 */
const MARKET_PICKER_LIMIT = 100;

/**
 * @description
 * The Markets of the active Store and the means to pick one, without rendering. It lists up to 100
 * Markets, by code. A page can pick a Market in a scope of its own only (see
 * {@link LocalScopeProvider}), so `isVisible` is true there, when the Store has more than one Market.
 *
 * @docsCategory hooks
 * @docsPage useMarketPicker
 * @since 4.0.0
 */
export function useMarketPicker() {
    const { scope, market, setMarket } = useScope();
    // The page's Store can be one the Dashboard's scope can't read
    const scopedApi = useScopedApi();
    const localScope = useLocalScope();
    const localQueryKey = localScope?.queryKey;
    const storeId = scope?.storeId;
    const { data } = useQuery({
        queryKey: ['storeMarkets', storeId, localQueryKey],
        queryFn: () =>
            scopedApi.query(storeMarketsDocument, {
                id: storeId as string,
                options: { take: MARKET_PICKER_LIMIT, sort: { code: 'ASC' } },
            }),
        enabled: !!storeId,
        // The Markets of one Store must not show while another Store's load
        placeholderData: undefined,
    });
    const markets = data?.store?.markets.items ?? [];
    return {
        markets,
        activeMarketCode: scope?.marketCode ?? market?.code,
        setMarket,
        isVisible: !!localScope && markets.length > 1,
    };
}
