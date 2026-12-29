import type { FacetedFilter } from '@/vdb/components/data-table/data-table.js';
import type { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { getScopeTargetKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';

import { hiddenFilterColumn, stripListFilter } from '../list-filter.js';
import { getStoreSearch, getStoreSearchScope } from '../store-search.js';

import { canPickScopeStore } from './can-pick-store.js';
import { StoreFacetedFilter } from './store-faceted-filter.js';
import { useStoreFilterScope } from './store-filter-scope.js';

/**
 * The id of the Store filter of a list. It is not a field of the list query: the filter sets the
 * scope of the {@link StoreFilterScope} around the list.
 */
export const STORE_FILTER_ID = 'storeFilter';

const HIDDEN: Record<string, boolean> = { [STORE_FILTER_ID]: false };

/**
 * Returns what a list in a `StoreFilterScope` needs for its Store filter. Without the filter, the
 * list shows the records of the Dashboard's scope: every Store, or the Store picked in the sidebar.
 * There is no filter in a shop with one Store, for an administrator of one Store, and for a Seller.
 *
 * Spread the returned objects into the props of the list, and pass the list's own
 * `transformVariables` through `transformVariables`.
 */
export function useStoreFilter() {
    const { t } = useLingui();
    const { outerScope, setFilterScope } = useStoreFilterScope();
    const { scope, coverage } = useScope();
    const severalStores = useStoreCount() > 1;
    // From the scope the list works in, not from the one asked for: a Store which the server
    // refuses, such as a deleted one, filters nothing
    const isFiltered = !!scope && !!outerScope && getScopeTargetKey(scope) !== getScopeTargetKey(outerScope);
    const value = isFiltered ? getStoreSearch(scope) : undefined;
    // A link can filter a list by Store where the filter is not offered. It can then be removed.
    const isShown = value !== undefined || (severalStores && canPickScopeStore(outerScope, coverage));

    return useMemo(() => {
        const filter: FacetedFilter = {
            title: t`Store`,
            component: StoreFacetedFilter,
            control: {
                value: value === undefined ? undefined : [value],
                onChange: next => setFilterScope(getStoreSearchScope(next?.[0])),
            },
        };
        return {
            /** For `facetedFilters`. */
            facetedFilters: isShown ? { [STORE_FILTER_ID]: filter } : {},
            /** For `additionalColumns`: the filter's hidden column. */
            additionalColumns: (isShown ? { [STORE_FILTER_ID]: hiddenFilterColumn } : {}) as Record<
                string,
                ColumnDefWithMetaDependencies<any>
            >,
            /**
             * For `defaultVisibility` of a list that names the columns it hides. A list that names
             * only the columns it shows hides the filter's column without it.
             */
            defaultVisibility: HIDDEN,
            /** Leaves a Store filter of a saved view out of the list query, where it is not offered. */
            transformVariables: <V>(variables: V): V => stripListFilter(variables, STORE_FILTER_ID),
        };
    }, [t, isShown, value, setFilterScope]);
}
