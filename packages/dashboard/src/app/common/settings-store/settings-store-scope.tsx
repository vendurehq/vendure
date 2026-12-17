import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import type { ReactNode } from 'react';

import { type SettingsRecord, type SettingsStore, useSettingsStore } from './settings-store.js';

export interface SettingsStoreScopeProps {
    /** The records the page shows. */
    record: SettingsRecord;
    /** The Store picked on the page, normally the `storeId` search parameter. */
    pickedStoreId: string | undefined;
    children: (settingsStore: SettingsStore) => ReactNode;
}

/**
 * Gives a Markets or SalesChannels page the Store it shows, and runs the page in the scope of
 * `getSettingsPageScope`. The Store is resolved out here, so the Store of the Dashboard's scope is
 * the default.
 */
export function SettingsStoreScope({ record, pickedStoreId, children }: Readonly<SettingsStoreScopeProps>) {
    const { pageScope, ...settingsStore } = useSettingsStore(record, pickedStoreId);
    const page = children(settingsStore);
    return pageScope ? <LocalScopeProvider scope={pageScope}>{page}</LocalScopeProvider> : page;
}
