import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { getStoreSearch, getStoreSearchScope } from './store-search.js';

/**
 * Runs a list page in the Store of its `store` search param, or in the Dashboard's scope without
 * one. The route validates the param with `validateStoreListSearch`. `setScope()` on the page, such
 * as from its `ScopeStorePicker`, sets the param and goes back to the first page of the list.
 */
export function StoreSearchScope({ children }: Readonly<{ children: ReactNode }>) {
    const store = useSearch({ strict: false, select: search => search.store });
    const navigate = useNavigate();
    return (
        <LocalScopeProvider
            scope={getStoreSearchScope(store)}
            onScopeChange={next =>
                navigate({
                    to: '.',
                    search: (prev: Record<string, unknown>) => ({
                        ...prev,
                        store: getStoreSearch(next),
                        page: undefined,
                    }),
                })
            }
        >
            {children}
        </LocalScopeProvider>
    );
}
