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
 * Resolves the Store of a settings page: the Store picked on the page, such as the Store whose
 * page links to "Add market". Without one, in a Store or Seller scope the server uses the active
 * Store. In the All Stores scope the server needs a Store as soon as there are two, so it is the
 * first Store.
 */
export function resolveSettingsStore(input: {
    scope: DashboardScope | undefined;
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
}): SettingsStore {
    const { scope, pickedStoreId, firstStoreId } = input;
    if (scope?.kind !== 'GLOBAL') {
        return { needsStore: false, storeId: pickedStoreId, ready: !!scope };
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
