import { useScope } from '@/vdb/hooks/use-scope.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * The Store whose Markets or SalesChannels a settings page lists or creates.
 */
export interface SettingsStore {
    /** True in the All Stores scope, where the page has to name a Store, so it shows a Store picker. */
    needsStore: boolean;
    /** The Store sent to the server, or undefined to let the server use the Store of the active scope. */
    storeId: string | undefined;
    /** False until the Store is known, so the page doesn't query without one. */
    ready: boolean;
}

/**
 * Resolves the Store of a settings page. In a Store or Seller scope the server uses the active
 * Store, and a Store picked in the URL is ignored: the page shows no picker, so it must not list
 * another Store's items. In the All Stores scope the server needs a Store as soon as there are
 * two, so it is the picked Store (such as the Store whose page links to "Add market") or else the
 * first Store.
 */
export function resolveSettingsStore(input: {
    scope: DashboardScope | undefined;
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
}): SettingsStore {
    const { scope, pickedStoreId, firstStoreId } = input;
    if (scope?.kind !== 'GLOBAL') {
        return { needsStore: false, storeId: undefined, ready: !!scope };
    }
    const storeId = pickedStoreId ?? firstStoreId;
    return { needsStore: true, storeId, ready: !!storeId };
}

/**
 * The Store of a settings page: see {@link resolveSettingsStore}. `pickedStoreId` is the Store
 * picked on the page, normally the `storeId` search parameter.
 */
export function useSettingsStore(pickedStoreId: string | undefined): SettingsStore {
    const { scope, stores } = useScope();
    return resolveSettingsStore({ scope, pickedStoreId, firstStoreId: stores.items[0]?.id });
}

/**
 * True when the scope covers the given Store: the All Stores scope, or a scope in that Store.
 */
export function isStoreInScope(scope: DashboardScope | undefined, storeId: string): boolean {
    return scope?.kind === 'GLOBAL' || scope?.storeId === storeId;
}

/**
 * True when a Market or SalesChannel can be created in the given Store from the current scope:
 * in the All Stores scope, where the new page takes the Store from the URL, or in that Store's
 * own scope. In another Store's scope the new page would use the active Store instead.
 */
export function canCreateInStore(scope: DashboardScope | undefined, storeId: string): boolean {
    return isStoreInScope(scope, storeId);
}

/**
 * {@link canCreateInStore} for the active scope.
 */
export function useCanCreateInStore(storeId: string): boolean {
    const { scope } = useScope();
    return canCreateInStore(scope, storeId);
}

/**
 * Validates the search of a page with a `storeId` parameter and keeps the other parameters, such
 * as the page and the sort of a list. An id in the URL can be parsed as a number, so it is read
 * as a string.
 */
export function validateStoreIdSearch(search: Record<string, unknown>): { storeId?: string } {
    const { storeId, ...rest } = search;
    return {
        ...rest,
        storeId: typeof storeId === 'string' || typeof storeId === 'number' ? String(storeId) : undefined,
    };
}
