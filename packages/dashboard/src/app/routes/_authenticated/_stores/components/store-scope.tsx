import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import type { ReactNode } from 'react';

import {
    getSettingsPageScope,
    type SettingsRecord,
} from '../../../../common/store-settings-page/settings-page-store.js';

/**
 * Runs a block of the Store page in the scope that the Markets or SalesChannels page of the Store
 * works in: see `getSettingsPageScope`. Its Markets and sales channels are then read, and checked
 * for permissions, as on those pages, whatever the Dashboard's scope. A Store which the role
 * assignments don't cover leaves the block in the Dashboard's scope.
 */
export function StoreScope({
    storeId,
    record,
    children,
}: Readonly<{ storeId: string; record: SettingsRecord; children: ReactNode }>) {
    const { scopes } = useAuth();
    const scope = getSettingsPageScope({ scopes, record, storeId });
    return scope ? <LocalScopeProvider scope={scope}>{children}</LocalScopeProvider> : children;
}
