import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { hasAllowedPermissionInScope, type UserScopes } from '@/vdb/utils/permissions-in-store.js';
import {
    type DashboardScope,
    getScopeCoverage,
    isScopeCovered,
    type ScopeCoverage,
} from '@/vdb/utils/scope.js';

/** The records of a settings page whose Store is picked on the page. */
export type SettingsRecord = 'Market' | 'SalesChannel';

/** The permissions a Markets or SalesChannels page uses: it reads, creates, updates and deletes. */
function settingsPagePermissions(record: SettingsRecord): string[][] {
    return ['Read', 'Create', 'Update', 'Delete'].map(action => [`${action}Settings`, `${action}${record}`]);
}

/**
 * True when the global role assignments hold every permission a Markets or SalesChannels page uses.
 * The global scope checks only those, so anyone else would lose the permissions their Store role
 * assignments give them there.
 */
export function hasGlobalSettingsPermissions(
    scopes: UserScopes | undefined,
    record: SettingsRecord,
): boolean {
    return settingsPagePermissions(record).every(allowList =>
        hasAllowedPermissionInScope(scopes, undefined, allowList, new Map()),
    );
}

/**
 * The scope a Markets or SalesChannels page works in, and the blocks of a Store's page which show
 * its Markets and SalesChannels. The server reads and writes a Store's records in that Store's
 * scope or in the global one.
 * - The global scope, when the global role assignments hold every permission the page uses. It
 *   reads any Store's records, so the page doesn't depend on the Store in the URL.
 * - Otherwise the scope of the Store in the URL, when the role assignments cover it: where the
 *   Store's role assignments add theirs, such as `UpdateMarket` in one Store next to a global
 *   `ReadSettings`, or those of an administrator of several Stores.
 * - Undefined, the Dashboard's scope, without a Store in the URL or for a Store which the role
 *   assignments don't cover.
 *
 * The page, its route loader and the blocks of the Store page call it, so that they work in the
 * same scope.
 */
export function getSettingsPageScope(input: {
    scopes: UserScopes | undefined;
    record: SettingsRecord;
    /** The `storeId` search parameter, or the Store of the Store page. */
    storeId: string | undefined;
}): DashboardScope | undefined {
    const { scopes, record, storeId } = input;
    const coverage = getScopeCoverage(scopes);
    if (coverage.global && hasGlobalSettingsPermissions(scopes, record)) {
        return { kind: 'GLOBAL' };
    }
    if (!storeId) {
        return undefined;
    }
    const scope: DashboardScope = { kind: 'STORE', storeId };
    return isScopeCovered(scope, coverage) ? scope : undefined;
}

/**
 * The Store whose Markets or SalesChannels a settings page lists or creates.
 */
export interface SettingsStore {
    /** True for an administrator with a global role assignment, who picks the Store on the page. */
    needsStore: boolean;
    /** The Store sent to the server, or undefined to let the server use the Store of the active scope. */
    storeId: string | undefined;
    /** False until the Store is known, so the page doesn't query without one. */
    ready: boolean;
}

/**
 * Resolves the Store of a settings page. An administrator with a global role assignment picks the
 * Store on the page, whatever the Dashboard's scope: the picked Store (such as the Store whose page
 * links to "Add Market"), else the Store of the Dashboard's scope, else the first Store. Anyone else
 * works in the Store picked in the URL when their role assignments cover it, as from the page of
 * that Store: the page names it, without a picker. Otherwise they work in the active Store, which
 * the server uses, and a Store picked in the URL is ignored: the page must not list another Store's
 * items.
 */
export function resolveSettingsStore(input: {
    scope: DashboardScope | undefined;
    canUseGlobal: boolean;
    coverage: ScopeCoverage;
    isLoading: boolean;
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
}): SettingsStore {
    const { scope, canUseGlobal, coverage, isLoading, pickedStoreId, firstStoreId } = input;
    if (canUseGlobal) {
        const scopeStoreId = scope?.kind === 'STORE' ? scope.storeId : undefined;
        const storeId = pickedStoreId ?? scopeStoreId ?? firstStoreId;
        return { needsStore: true, storeId, ready: !isLoading && !!storeId };
    }
    if (pickedStoreId && isScopeCovered({ kind: 'STORE', storeId: pickedStoreId }, coverage)) {
        return { needsStore: false, storeId: pickedStoreId, ready: !isLoading };
    }
    return { needsStore: false, storeId: undefined, ready: !isLoading && !!scope };
}

/**
 * The Store of a settings page: see {@link resolveSettingsStore}, and the scope the page works in:
 * see {@link getSettingsPageScope}. `pickedStoreId` is the Store picked on the page, normally the
 * `storeId` search parameter. Call it outside the page's `LocalScopeProvider`, so that the Store of
 * the Dashboard's scope is the default.
 */
export function useSettingsStore(
    record: SettingsRecord,
    pickedStoreId: string | undefined,
): SettingsStore & { pageScope: DashboardScope | undefined } {
    const { scopes } = useAuth();
    const { scope, canUseGlobal, coverage, isLoading, stores } = useScope();
    const settingsStore = resolveSettingsStore({
        scope,
        canUseGlobal,
        coverage,
        isLoading,
        pickedStoreId,
        firstStoreId: stores.items[0]?.id,
    });
    return { ...settingsStore, pageScope: getSettingsPageScope({ scopes, record, storeId: pickedStoreId }) };
}

/**
 * True when the scope covers the given Store: the All Stores scope, or a scope in that Store.
 */
export function isStoreInScope(scope: DashboardScope | undefined, storeId: string): boolean {
    return scope?.kind === 'GLOBAL' || scope?.storeId === storeId;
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
