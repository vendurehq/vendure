import { graphql } from '@/vdb/graphql/graphql.js';
import { useInsightsWidgetScope } from '@/vdb/hooks/use-insights-widget-scope.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useQuery } from '@tanstack/react-query';

const latestOrderCurrencyDocument = graphql(`
    query LatestOrderCurrency {
        orders(options: { take: 1, filter: { active: { eq: false } }, sort: { orderPlacedAt: DESC } }) {
            items {
                id
                currencyCode
            }
        }
    }
`);

/**
 * The currency in which an Insights widget shows the amounts of orders: that of the Market of the
 * page. A Seller scope and the All Stores scope have no Market, so there it is the currency of the
 * latest order, and undefined when there are no orders.
 */
export function useOrdersCurrency(): { currencyCode: string | undefined; isLoading: boolean } {
    const { market, store } = useScope();
    const { api, queryKey } = useInsightsWidgetScope();
    const marketCurrency = market?.currencyCode ?? store?.defaultMarket?.currencyCode;
    const { data, isLoading } = useQuery({
        queryKey: ['insightsOrdersCurrency', queryKey],
        queryFn: () => api.query(latestOrderCurrencyDocument),
        enabled: !marketCurrency,
        staleTime: 60_000,
    });
    return { currencyCode: marketCurrency ?? data?.orders.items[0]?.currencyCode, isLoading };
}
