import { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import type { api } from '@/vdb/graphql/api.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnFiltersState } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo } from 'react';

import {
    applyPurchasableVariantIds,
    extractSearchVariantIds,
    getPurchasableFilterSelection,
    isNoSearchPluginError,
    MAX_PURCHASABLE_VARIANT_IDS,
    PURCHASABLE_FALSE_VALUE,
    PURCHASABLE_FILTER_ID,
    PURCHASABLE_TRUE_VALUE,
    PURCHASABLE_VARIANT_IDS_QUERY_KEY,
    removePurchasableColumnFilter,
    stripPurchasableFilter,
} from '../../../../common/variants/purchasable-filter.js';
import { searchPurchasableVariantIdsDocument } from '../product-variants.graphql.js';

function hasPurchasableFilter(columnFilters: ColumnFiltersState | undefined) {
    return !!columnFilters?.some(f => f.id === PURCHASABLE_FILTER_ID);
}

const hiddenColumn: ColumnDefWithMetaDependencies<any> = {
    header: '',
    cell: () => null,
    enableSorting: false,
    enableHiding: false,
    enableColumnFilter: false,
};

interface PurchasableSearchResult {
    ids: string[];
    totalItems: number;
    truncated: boolean;
}

async function fetchPurchasableVariantIds(
    scopedApi: typeof api,
    purchasable: boolean,
    term: string,
): Promise<PurchasableSearchResult> {
    const result = await scopedApi.query(searchPurchasableVariantIdsDocument, {
        input: {
            groupByProduct: false,
            purchasable,
            ...(term ? { term } : {}),
            take: MAX_PURCHASABLE_VARIANT_IDS,
            skip: 0,
        },
    });
    const ids = extractSearchVariantIds(result.search.items);
    const totalItems = result.search.totalItems;
    return {
        ids,
        totalItems,
        truncated: totalItems > MAX_PURCHASABLE_VARIANT_IDS,
    };
}

/**
 * Provides the Purchasable faceted filter for the Product Variants list page.
 * Shown only in Store scopes with a resolved Market (where `SearchInput.purchasable` has price
 * rows); hidden and stripped in Global, Seller (with or without Store), and Market-less scopes.
 * The scope is the page's: the Store which the list's "Sold in" picker sets.
 */
export function usePurchasableVariantFilter(pageId: string, searchTerm = '') {
    const { t } = useLingui();
    const { scope, store, market, isLoading: isScopeLoading } = useScope();
    const scopedApi = useScopedApi();
    const { settings, setTableSettings } = useUserSettings();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const urlFilters = useSearch({ strict: false, select: search => search.filters });

    // `SqlSearchStrategy` only evaluates `purchasable` when `hasPrices` is true:
    // Store scope with a resolved Market (never Global or Seller contexts).
    // While `activeScope` is still hydrating after a page reload, avoid treating a
    // persisted Store scope as unavailable so we don't wipe the user's filter.
    const isStoreScope = scope?.kind === 'STORE';
    const isUnavailable = !isScopeLoading && (!isStoreScope || !store || !market);
    const showFilter = isStoreScope && (isScopeLoading || !isUnavailable);
    const scopeKey = getScopeKey(scope);
    const normalizedTerm = searchTerm.trim();

    // The list page reads its filters from the URL first, then from the stored table settings
    const settingsFilters = settings.tableSettings?.[pageId]?.columnFilters;
    const columnFilters = Array.isArray(urlFilters) ? (urlFilters as ColumnFiltersState) : settingsFilters;
    const settingsHavePurchasable = hasPurchasableFilter(settingsFilters);
    const urlHasPurchasable =
        Array.isArray(urlFilters) && hasPurchasableFilter(urlFilters as ColumnFiltersState);
    const rawSelection = getPurchasableFilterSelection(columnFilters);
    const isWaitingForScope = isScopeLoading && isStoreScope && rawSelection !== undefined;
    const purchasableSelection = isScopeLoading || isUnavailable ? undefined : rawSelection;

    const removeFromSettings = useCallback(() => {
        setTableSettings(pageId, 'columnFilters', removePurchasableColumnFilter(settingsFilters));
    }, [pageId, settingsFilters, setTableSettings]);

    const removeFromUrl = useCallback(
        (replace: boolean) => {
            void navigate({
                to: '.',
                replace,
                search: (prev: Record<string, unknown>) =>
                    ({
                        ...prev,
                        filters: removePurchasableColumnFilter(prev.filters as ColumnFiltersState),
                    }) as never,
            });
        },
        [navigate],
    );

    // Strip stale purchasableFilter from the persisted table settings and from the URL when
    // switching into a scope where purchasable filtering is unavailable (never while scope
    // metadata is still loading).
    useEffect(() => {
        if (isUnavailable && settingsHavePurchasable) {
            removeFromSettings();
        }
    }, [isUnavailable, settingsHavePurchasable, removeFromSettings]);

    useEffect(() => {
        if (isUnavailable && urlHasPurchasable) {
            removeFromUrl(true);
        }
    }, [isUnavailable, urlHasPurchasable, removeFromUrl]);

    const isSearchActive = !isScopeLoading && !isUnavailable && purchasableSelection !== undefined;

    const {
        data: searchResult,
        isPending,
        isError,
        error,
        dataUpdatedAt,
        refetch,
    } = useQuery({
        queryKey: [PURCHASABLE_VARIANT_IDS_QUERY_KEY, scopeKey, purchasableSelection, normalizedTerm],
        queryFn: () => fetchPurchasableVariantIds(scopedApi, purchasableSelection as boolean, normalizedTerm),
        enabled: isSearchActive,
        placeholderData: undefined,
        retry: (failureCount, err) => !isNoSearchPluginError(err) && failureCount < 1,
    });

    const invalidate = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: [PURCHASABLE_VARIANT_IDS_QUERY_KEY] });
    }, [queryClient]);

    const clearFilter = useCallback(() => {
        removeFromSettings();
        if (urlHasPurchasable) {
            removeFromUrl(false);
        }
    }, [removeFromSettings, removeFromUrl, urlHasPurchasable]);

    const retrySearch = useCallback(() => {
        void refetch();
    }, [refetch]);

    // Pause the `productVariants` list query while scope metadata or `search` is in flight
    // or has errored, so unfiltered rows are never flashed or silently shown when active.
    const isLoading = isWaitingForScope || (isSearchActive && isPending);
    const queryEnabled =
        !isWaitingForScope && (!isSearchActive || (!isPending && !isError && searchResult !== undefined));
    const searchError = isSearchActive && isError ? error : null;
    const isTruncated = isSearchActive && !!searchResult?.truncated;
    const totalMatching = searchResult?.totalItems ?? 0;

    return useMemo(() => {
        const facetedFilter = {
            title: t`Purchasable`,
            options: [
                { label: t`Purchasable`, value: PURCHASABLE_TRUE_VALUE },
                { label: t`Not purchasable`, value: PURCHASABLE_FALSE_VALUE },
            ],
        };
        return {
            additionalColumns: (showFilter ? { [PURCHASABLE_FILTER_ID]: hiddenColumn } : {}) as Record<
                string,
                ColumnDefWithMetaDependencies<any>
            >,
            facetedFilters: showFilter ? { [PURCHASABLE_FILTER_ID]: facetedFilter } : {},
            queryEnabled,
            isLoading,
            error: searchError,
            isNoSearchPlugin: isNoSearchPluginError(searchError),
            isTruncated,
            totalMatching,
            cap: MAX_PURCHASABLE_VARIANT_IDS,
            invalidate,
            clearFilter,
            retrySearch,
            transformVariables: <V>(variables: V): V => {
                if (!isSearchActive) {
                    return stripPurchasableFilter(variables);
                }
                return applyPurchasableVariantIds(variables, searchResult?.ids);
            },
            // Use lightweight version metadata (`dataUpdatedAt`) instead of embedding the
            // full ID array in the React Query cache key.
            transformQueryKey: (queryKey: any[]) => [
                ...queryKey,
                showFilter ? scopeKey : 'unavailable',
                purchasableSelection,
                normalizedTerm,
                isSearchActive ? dataUpdatedAt : 0,
            ],
        };
    }, [
        t,
        showFilter,
        isSearchActive,
        queryEnabled,
        isLoading,
        searchError,
        isTruncated,
        totalMatching,
        invalidate,
        clearFilter,
        retrySearch,
        searchResult,
        scopeKey,
        purchasableSelection,
        normalizedTerm,
        dataUpdatedAt,
    ]);
}
