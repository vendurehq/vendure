import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import type { ReactNode } from 'react';

import { SETTINGS_STORE_SCOPE, type SettingsStore, useSettingsStore } from './settings-store.js';

export interface SettingsStoreScopeProps {
    /** The Store picked on the page, normally the `storeId` search parameter. */
    pickedStoreId: string | undefined;
    children: (settingsStore: SettingsStore) => ReactNode;
}

/**
 * Gives a Markets or SalesChannels page the Store it shows. For an administrator of all Stores,
 * who picks that Store on the page, the page works in {@link SETTINGS_STORE_SCOPE}. The Store is
 * resolved out here, so the Store of the Dashboard's scope is the default.
 */
export function SettingsStoreScope({ pickedStoreId, children }: Readonly<SettingsStoreScopeProps>) {
    const settingsStore = useSettingsStore(pickedStoreId);
    const page = children(settingsStore);
    return settingsStore.needsStore ? (
        <LocalScopeProvider scope={SETTINGS_STORE_SCOPE}>{page}</LocalScopeProvider>
    ) : (
        page
    );
}
