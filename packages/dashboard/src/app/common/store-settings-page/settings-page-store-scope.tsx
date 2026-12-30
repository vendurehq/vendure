import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { ReactNode } from 'react';

import { type SettingsRecord, type SettingsPageStore, useSettingsPageStore } from './settings-page-store.js';

export interface SettingsPageStoreScopeProps {
    /** The records the page shows. */
    record: SettingsRecord;
    /** The Store picked on the page, normally the `store` search parameter. */
    pickedStoreId: string | undefined;
    children: (settingsPageStore: SettingsPageStore) => ReactNode;
}

/**
 * Gives the page of a Market or SalesChannel the Store of a new one, and runs the page in the scope of
 * `getSettingsPageScope`. The Store is resolved out here, so the Store of the Dashboard's scope is
 * the default.
 */
export function SettingsPageStoreScope({
    record,
    pickedStoreId,
    children,
}: Readonly<SettingsPageStoreScopeProps>) {
    const { pageScope, ...settingsPageStore } = useSettingsPageStore(record, pickedStoreId);
    const { setScope, isScopeFixed } = useScope();
    // The provider stays without a scope too, so that picking a Store keeps what the form holds.
    // The page then works in the Dashboard's scope, and a change of scope changes that one, unless
    // the administrator always works in all Stores.
    return (
        <LocalScopeProvider
            scope={pageScope}
            onScopeChange={pageScope || isScopeFixed ? undefined : setScope}
        >
            {children(settingsPageStore)}
        </LocalScopeProvider>
    );
}
