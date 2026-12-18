import type { api } from '@/vdb/graphql/api.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useMemo } from 'react';

/**
 * @description
 * The `placeholderData` of an Insights widget query, as {@link useInsightsWidgetScope} returns it.
 *
 * @docsCategory hooks
 * @docsPage useInsightsWidgetScope
 * @since 4.0.0
 */
export type InsightsWidgetPlaceholderData = <TData>(
    previousData: TData | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
) => TData | undefined;

/**
 * @description
 * What an Insights widget needs to show the Store of the Insights page, as
 * {@link useInsightsWidgetScope} returns it.
 *
 * @docsCategory hooks
 * @docsPage useInsightsWidgetScope
 * @since 4.0.0
 */
export interface InsightsWidgetScope {
    /** The API client which sends requests in the Store of the Insights page. */
    api: typeof api;
    /**
     * The part of the query key for the Store of the Insights page. Add it as the last part of the
     * widget's query key, so that each Store has its own data.
     */
    queryKey: string | undefined;
    /**
     * The `placeholderData` of the widget's query. The figures on screen stay while the query loads
     * again for the same Store, as for another date range, but not when the page shows another
     * Store: its figures would show in the currency of the new Store until the new ones arrive.
     */
    placeholderData: InsightsWidgetPlaceholderData;
}

/**
 * The `placeholderData` of a widget query whose key ends with `scopeKey`: it keeps the previous
 * data of a query whose key ends with the same part.
 */
function keepDataOfSameScope(scopeKey: string | undefined): InsightsWidgetPlaceholderData {
    return (previousData, previousQuery) =>
        previousQuery && previousQuery.queryKey.at(-1) === scopeKey ? previousData : undefined;
}

/**
 * @description
 * Gives an Insights widget the Store of the Insights page. The page shows one Store, which an
 * administrator of several Stores picks on the page, so it can be another Store than the
 * Dashboard's. Inside the page, `useScope()` returns that Store and its Market, for example for
 * the currency of an amount.
 *
 * Send the widget's requests with the returned `api`, add `queryKey` as the last part of the
 * query key, and pass `placeholderData` to the query.
 *
 * @example
 * ```tsx
 * const { dateRange } = useWidgetFilters();
 * const { api, queryKey, placeholderData } = useInsightsWidgetScope();
 * const { data } = useQuery({
 *     queryKey: [INSIGHTS_WIDGET_QUERY_KEY, 'my-widget', dateRange, queryKey],
 *     queryFn: () => api.query(myWidgetDocument, { from: dateRange.from, to: dateRange.to }),
 *     placeholderData,
 * });
 * ```
 *
 * @docsCategory hooks
 * @docsPage useInsightsWidgetScope
 * @docsWeight 0
 * @since 4.0.0
 */
export function useInsightsWidgetScope(): InsightsWidgetScope {
    const scopedApi = useScopedApi();
    const queryKey = useLocalScope()?.queryKey;
    return useMemo(
        () => ({ api: scopedApi, queryKey, placeholderData: keepDataOfSameScope(queryKey) }),
        [scopedApi, queryKey],
    );
}
