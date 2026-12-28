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
 * Gives a Markets or SalesChannels page the Store it shows, and runs the page in the scope of
 * `getSettingsPageScope`. The Store is resolved out here, so the Store of the Dashboard's scope is
 * the default.
 */
export function SettingsPageStoreScope({
    record,
    pickedStoreId,
    children,
}: Readonly<SettingsPageStoreScopeProps>) {
    const { pageScope, ...settingsPageStore } = useSettingsPageStore(record, pickedStoreId);
    const page = children(settingsPageStore);
    return pageScope ? <LocalScopeProvider scope={pageScope}>{page}</LocalScopeProvider> : page;
}
