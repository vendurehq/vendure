import {
    ActionBarItem,
    type AnyRoute,
    type DashboardScope,
    LocalScopeProvider,
    ScopeStorePicker,
} from '@vendure/dashboard';
import type { ReactNode } from 'react';

/**
 * Lets a page show the grants, activity or statistics of one Store, which the `store` search param
 * keeps. Without it, the page works where the administrator works. In all Stores, the server then
 * returns only what belongs to no Store.
 */
export function StoreScope({ route, children }: Readonly<{ route: AnyRoute; children: ReactNode }>) {
    const search = route.useSearch();
    const navigate = route.useNavigate();
    return (
        <LocalScopeProvider
            scope={search.store ? { kind: 'STORE', storeId: String(search.store) } : undefined}
            onScopeChange={(scope: DashboardScope) =>
                void navigate({ search: { ...search, store: scope.storeId } })
            }
        >
            {children}
        </LocalScopeProvider>
    );
}

/** Picks the Store of a page in a {@link StoreScope}. It renders nothing without a Store to pick. */
export function StorePickerItem() {
    return (
        <ActionBarItem itemId="store-picker">
            <ScopeStorePicker />
        </ActionBarItem>
    );
}
