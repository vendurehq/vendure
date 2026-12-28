import type { DefinedDateRange } from '@/vdb/framework/dashboard-widget/widget-filters-context.js';
import { api } from '@/vdb/graphql/api.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { INSIGHTS_WIDGET_QUERY_KEY } from '@/vdb/hooks/use-insights-refresh.js';
import { SCOPE_LIST_PAGE_SIZE } from '@/vdb/hooks/use-paged-list.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { useStoreListHeaders } from '@/vdb/hooks/use-store-list-headers.js';
import { getPermissionsInStore } from '@/vdb/utils/scope-permissions.js';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useState } from 'react';

import { homeStoreSummariesDocument } from './store-overview.graphql.js';
import { getFirstStores, MAX_PLAIN_STORES, type OverviewStore, type StoreSummary } from './store-overview.js';

const SEARCH_DEBOUNCE_MS = 250;

export interface StoreOverviewRow {
    store: OverviewStore;
    /** Its orders in the period. Undefined while they load, and when they can't be read. */
    summary: StoreSummary | undefined;
    /** Its orders are on their way. False in a Store whose orders can't be read. */
    isLoadingSummary: boolean;
}

/**
 * The Stores which Home has shown. They keep their row, so no row goes away on a click. A search
 * starts over with the selected Store, so the searches do not add one row after another.
 */
function useShownStores(selectedStore: OverviewStore | undefined, isListed: boolean) {
    const [shownStores, setShownStores] = useState<OverviewStore[]>([]);
    const isShown = shownStores.some(({ id }) => id === selectedStore?.id);
    if (selectedStore && (!isShown || (isListed && shownStores.length > 1))) {
        setShownStores(isListed ? [selectedStore] : [...shownStores, selectedStore]);
    }
    return shownStores;
}

/**
 * The Stores of the administrator with their orders in the period of Home. In a shop with many
 * Stores these are the ones with the most orders, until the administrator searches or shows all.
 */
export function useStoreOverview(dateRange: DefinedDateRange) {
    const { scope, stores, store: selectedStore } = useScope();
    const { scopes } = useAuth();
    const storeCount = useStoreCount();
    const isMany = storeCount > MAX_PLAIN_STORES;
    const [showAll, setShowAll] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedTerm = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);
    const isListed = isMany && (showAll || debouncedTerm.length > 0);

    const shownStores = useShownStores(selectedStore, isListed);

    // As the list of the Stores, the figures do not depend on the Store which Home shows
    const headers = useStoreListHeaders();
    const period = { startDate: dateRange.from.toISOString(), endDate: dateRange.to.toISOString() };
    const loadSummaries = async (input: { storeIds: string[] } | { take: number }) => {
        const result = await api.query(
            homeStoreSummariesDocument,
            { input: { ...period, ...input } },
            headers,
        );
        return result.dashboardStoreSummaries;
    };
    const queryKey = [INSIGHTS_WIDGET_QUERY_KEY, 'home-store-summaries', headers, period];

    const top = useQuery({
        queryKey: [...queryKey, { take: MAX_PLAIN_STORES }],
        queryFn: () => loadSummaries({ take: MAX_PLAIN_STORES }),
        enabled: isMany && !isListed,
    });
    const list = useScopeStoreList(isListed, debouncedTerm);
    const isLoading = stores.isLoading || (isListed ? list.isLoading : isMany && top.isPending);

    let rowStores: readonly OverviewStore[] = stores.items;
    if (isListed) {
        rowStores = list.items;
    } else if (isMany) {
        rowStores = getFirstStores({
            topStores: top.data?.map(({ store }) => store) ?? [],
            stores: stores.items,
            keep: shownStores,
        });
    }

    const canReadOrdersIn = (storeId: string) => getPermissionsInStore(scopes, storeId).has('ReadOrder');
    const known = isMany && !isListed ? (top.data ?? []) : [];
    const unknownIds = rowStores
        .map(({ id }) => id)
        .filter(id => canReadOrdersIn(id) && !known.some(({ store }) => store.id === id));
    // Page by page, so another page does not load the ones before it again
    const pages = isLoading
        ? []
        : Array.from({ length: Math.ceil(unknownIds.length / SCOPE_LIST_PAGE_SIZE) }, (_, page) =>
              unknownIds.slice(page * SCOPE_LIST_PAGE_SIZE, (page + 1) * SCOPE_LIST_PAGE_SIZE),
          );
    const others = useQueries({
        queries: pages.map(storeIds => ({
            queryKey: [...queryKey, { storeIds }],
            queryFn: () => loadSummaries({ storeIds }),
        })),
    });

    const queries = isMany && !isListed ? [top, ...others] : others;
    const summaries = [...known, ...others.flatMap(({ data }) => data ?? [])];
    // As in the widgets, the figures of the last period stay on screen until the new ones arrive
    const isLoadingSummaries = queries.some(
        ({ isPending, isPlaceholderData }) => isPending || isPlaceholderData,
    );
    const failed = queries.filter(({ isError }) => isError);
    return {
        rows: rowStores.map((store): StoreOverviewRow => {
            const summary = summaries.find(({ store: { id } }) => id === store.id);
            return {
                store,
                summary,
                isLoadingSummary: !summary && isLoadingSummaries && canReadOrdersIn(store.id),
            };
        }),
        // The scope names the Store at once, so a click marks its row before the Store has loaded
        selectedStoreId: scope?.storeId ?? selectedStore?.id,
        /** Without it in any Store on screen, the figures have no column. */
        canReadOrders: rowStores.some(({ id }) => canReadOrdersIn(id)),
        storeCount,
        isMany,
        isListed,
        isLoading,
        isError: failed.length > 0,
        retry: () => failed.forEach(({ refetch }) => void refetch()),
        searchTerm,
        setSearchTerm,
        showAll: () => setShowAll(true),
        hasNextPage: isListed && list.hasNextPage,
        isFetchingNextPage: list.isFetchingNextPage,
        fetchNextPage: list.fetchNextPage,
    };
}
