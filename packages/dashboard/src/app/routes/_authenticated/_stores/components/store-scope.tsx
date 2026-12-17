import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import type { ReactNode } from 'react';

/**
 * Runs a block of the Store page in the Store the page shows, whatever the Dashboard's scope: its
 * Markets and sales channels are read, and checked for permissions, in that Store.
 */
export function StoreScope({ storeId, children }: Readonly<{ storeId: string; children: ReactNode }>) {
    return <LocalScopeProvider scope={{ kind: 'STORE', storeId }}>{children}</LocalScopeProvider>;
}
