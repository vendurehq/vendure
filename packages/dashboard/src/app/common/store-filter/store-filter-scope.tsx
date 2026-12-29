import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { type DashboardScope, getScopeTargetKey } from '@/vdb/utils/scope.js';
import { createContext, type ReactNode, useCallback, useContext, useMemo } from 'react';

import { useSetStoreSearch, useStoreSearchScope } from '../store-search-scope.js';

interface StoreFilterScopeValue {
    /** The scope around the list, in which the list works without a Store filter. */
    outerScope: DashboardScope | undefined;
    /** Filters the list by a Store, or by `undefined` removes the filter. */
    setFilterScope: (scope: DashboardScope | undefined) => void;
}

const StoreFilterScopeContext = createContext<StoreFilterScopeValue | undefined>(undefined);

/** The scope of the Store filter of a list, which {@link StoreFilterScope} holds. */
export function useStoreFilterScope(): StoreFilterScopeValue {
    const value = useContext(StoreFilterScopeContext);
    if (!value) {
        throw new Error('useStoreFilterScope must be used within a StoreFilterScope');
    }
    return value;
}

const isSameTarget = (a: DashboardScope, b: DashboardScope | undefined) =>
    !!b && getScopeTargetKey(a) === getScopeTargetKey(b);

/**
 * Runs a list in the Store of its Store filter: `scope`, or the scope around the list without one.
 * A `scope` which names the Store the Dashboard already works in is no filter.
 *
 * The rows of a Store, with their prices and their stock, can be read in that Store only, so the
 * filter sends the list's requests in its Store instead of adding a condition to the list query.
 */
export function StoreFilterScope({
    scope,
    onScopeChange,
    children,
}: Readonly<{
    scope: DashboardScope | undefined;
    onScopeChange: (scope: DashboardScope | undefined) => void;
    children: ReactNode;
}>) {
    const { scope: outerScope } = useScope();
    const setFilterScope = useCallback(
        (next: DashboardScope | undefined) =>
            onScopeChange(next && !isSameTarget(next, outerScope) ? next : undefined),
        [onScopeChange, outerScope],
    );
    const value = useMemo(() => ({ outerScope, setFilterScope }), [outerScope, setFilterScope]);
    return (
        <StoreFilterScopeContext.Provider value={value}>
            <LocalScopeProvider
                scope={scope && !isSameTarget(scope, outerScope) ? scope : undefined}
                onScopeChange={setFilterScope}
            >
                {children}
            </LocalScopeProvider>
        </StoreFilterScopeContext.Provider>
    );
}

/** A {@link StoreFilterScope} which keeps the Store in the `store` search param of the page. */
export function StoreSearchFilterScope({ children }: Readonly<{ children: ReactNode }>) {
    return (
        <StoreFilterScope scope={useStoreSearchScope()} onScopeChange={useSetStoreSearch()}>
            {children}
        </StoreFilterScope>
    );
}
