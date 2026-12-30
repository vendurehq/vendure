import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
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
    // The provider stays without a scope too, so that picking a Store keeps what the form holds
    return <LocalScopeProvider scope={pageScope}>{children(settingsPageStore)}</LocalScopeProvider>;
}
