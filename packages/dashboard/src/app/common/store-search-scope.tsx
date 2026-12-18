import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback, type ReactNode } from 'react';

import { getStoreSearch, getStoreSearchScope, validateStoreSearch } from './store-search.js';

/**
 * The `onScopeChange` of a page which works in the Store of its `store` search param: it sets the
 * param and goes back to the first page of a list.
 */
export function useSetStoreSearch() {
    const navigate = useNavigate();
    return useCallback(
        (next: DashboardScope) => {
            void navigate({
                to: '.',
                search: (prev: Record<string, unknown>) => ({
                    ...prev,
                    store: getStoreSearch(next),
                    page: undefined,
                }),
            });
        },
        [navigate],
    );
}

/**
 * Runs a page in the Store of its `store` search param, or in the Dashboard's scope without one.
 * `setScope()` on the page, such as from its `ScopeStorePicker`, sets the param and goes back to
 * the first page of a list.
 */
export function StoreSearchScope({ children }: Readonly<{ children: ReactNode }>) {
    // Validated here too: a route without `validateStoreSearch` parses `?store=2` to the number 2
    const store = useSearch({
        strict: false,
        select: search => validateStoreSearch({ store: search.store }).store,
    });
    const onScopeChange = useSetStoreSearch();
    return (
        <LocalScopeProvider scope={getStoreSearchScope(store)} onScopeChange={onScopeChange}>
            {children}
        </LocalScopeProvider>
    );
}

/**
 * The search of a link to a record of the page's rows, such as a row of a list whose "Sold in"
 * picker picked a Store: `{ store }`, so the record opens in the Store which lists it. Outside a
 * page scope there is none, and the record opens in the Dashboard's scope. Only for a link to a
 * page which reads its `store` search param, such as a page with `storeSearchRouteOptions`.
 */
export function useLocalStoreSearch(): { store: string } | undefined {
    const localScope = useLocalScope();
    const store = localScope ? getStoreSearch(localScope.scope) : undefined;
    return store ? { store } : undefined;
}
