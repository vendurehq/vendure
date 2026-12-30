import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import type { ReactNode } from 'react';

import { StoreSearchFilterScope } from '../store-filter/store-filter-scope.js';
import { getSettingsPageScope, type SettingsRecord } from '../store-settings-page/settings-page-store.js';

/**
 * The scope of a list with `useStoreGroups`. An administrator who holds every permission of the page
 * in all Stores lists the records of all Stores, whatever the Dashboard's scope. Anyone else lists
 * those of the Dashboard's scope. The Store filter of the list narrows it to one Store, which the
 * `store` search param names.
 */
export function StoreGroupsScope({
    record,
    children,
}: Readonly<{ record: SettingsRecord; children: ReactNode }>) {
    const { scopes } = useAuth();
    return (
        <LocalScopeProvider scope={getSettingsPageScope({ scopes, record, storeId: undefined })}>
            <StoreSearchFilterScope>{children}</StoreSearchFilterScope>
        </LocalScopeProvider>
    );
}
