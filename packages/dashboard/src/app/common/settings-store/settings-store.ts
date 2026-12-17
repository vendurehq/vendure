import { useScope } from '@/vdb/hooks/use-scope.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * The scope of the Markets and SalesChannels pages. The server reads and writes a Store's Markets
 * and SalesChannels in that Store's scope or in the global one, so an administrator of all Stores
 * works in the global scope and picks the Store on the page. The scope doesn't cover anyone else,
 * who keeps the Dashboard's scope.
 */
export const SETTINGS_STORE_SCOPE: DashboardScope = { kind: 'GLOBAL' };

/**
 * The Store whose Markets or SalesChannels a settings page lists or creates.
 */
export interface SettingsStore {
    /** True for an administrator of all Stores, who picks the Store on the page. */
    needsStore: boolean;
    /** The Store sent to the server, or undefined to let the server use the Store of the active scope. */
    storeId: string | undefined;
    /** False until the Store is known, so the page doesn't query without one. */
    ready: boolean;
}

/**
 * Resolves the Store of a settings page. An administrator of all Stores picks the Store on the
 * page, whatever the Dashboard's scope: the picked Store (such as the Store whose page links to
 * "Add market"), else the Store of the Dashboard's scope, else the first Store. Anyone else works
 * in the active Store, which the server uses, and a Store picked in the URL is ignored: the page
 * shows no picker, so it must not list another Store's items.
 */
export function resolveSettingsStore(input: {
    scope: DashboardScope | undefined;
    canUseGlobal: boolean;
    isLoading: boolean;
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
}): SettingsStore {
    const { scope, canUseGlobal, isLoading, pickedStoreId, firstStoreId } = input;
    if (!canUseGlobal) {
        return { needsStore: false, storeId: undefined, ready: !isLoading && !!scope };
    }
    const scopeStoreId = scope?.kind === 'STORE' ? scope.storeId : undefined;
    const storeId = pickedStoreId ?? scopeStoreId ?? firstStoreId;
    return { needsStore: true, storeId, ready: !isLoading && !!storeId };
}

/**
 * The Store of a settings page: see {@link resolveSettingsStore}. `pickedStoreId` is the Store
 * picked on the page, normally the `storeId` search parameter. Call it outside the page's
 * {@link SETTINGS_STORE_SCOPE}, so that the Store of the Dashboard's scope is the default.
 */
export function useSettingsStore(pickedStoreId: string | undefined): SettingsStore {
    const { scope, canUseGlobal, isLoading, stores } = useScope();
    return resolveSettingsStore({
        scope,
        canUseGlobal,
        isLoading,
        pickedStoreId,
        firstStoreId: stores.items[0]?.id,
    });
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
