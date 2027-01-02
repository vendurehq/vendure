import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { hasAllowedPermissionInScope, type UserScopes } from '@/vdb/utils/scope-permissions.js';
import {
    type DashboardScope,
    getScopeCoverage,
    isScopeCovered,
    type ScopeCoverage,
} from '@/vdb/utils/scope.js';

/** The records of a settings page which belong to one Store each. */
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
    /** The `store` search parameter, or the Store of the Store page. */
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

/** The Store in which the page of a new Market or SalesChannel creates it. */
export interface SettingsPageStore {
    /** The Store sent to the server, or undefined to let the server use the Store of the active scope. */
    storeId: string | undefined;
    /** True for an administrator with a global role assignment: the server then needs a `storeId`. */
    needsStore: boolean;
    /** True when the administrator picks the Store on the page, in a shop with several Stores. */
    picksStore: boolean;
}

/**
 * Resolves the Store of a new Market or SalesChannel. An administrator with a global role assignment
 * picks it on the page, whatever the Dashboard's scope. The Store in the URL is picked already, such
 * as the Store whose page links to "Add Market", and so is the Store of the Dashboard's scope. A shop
 * with one Store has nothing to pick. Anyone else works in the Store in the URL when their role
 * assignments cover it, as from the page of that Store. Otherwise they work in the active Store, which
 * the server uses, and a Store in the URL is ignored.
 */
export function resolveSettingsPageStore(input: {
    scope: DashboardScope | undefined;
    canUseGlobal: boolean;
    coverage: ScopeCoverage;
    storeCount: number;
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
}): SettingsPageStore {
    const { scope, canUseGlobal, coverage, storeCount, pickedStoreId, firstStoreId } = input;
    if (canUseGlobal) {
        const picksStore = storeCount > 1;
        const onlyStoreId = picksStore ? undefined : firstStoreId;
        const scopeStoreId = scope?.kind === 'STORE' ? scope.storeId : undefined;
        return { needsStore: true, picksStore, storeId: pickedStoreId ?? scopeStoreId ?? onlyStoreId };
    }
    const isCovered = !!pickedStoreId && isScopeCovered({ kind: 'STORE', storeId: pickedStoreId }, coverage);
    return { needsStore: false, picksStore: false, storeId: isCovered ? pickedStoreId : undefined };
}

/**
 * The Store of a settings page: see {@link resolveSettingsPageStore}, and the scope the page works in:
 * see {@link getSettingsPageScope}. `pickedStoreId` is the Store picked on the page, normally the
 * `store` search parameter. Call it outside the page's `LocalScopeProvider`, so that the Store of
 * the Dashboard's scope is the default.
 */
export function useSettingsPageStore(
    record: SettingsRecord,
    pickedStoreId: string | undefined,
): SettingsPageStore & { pageScope: DashboardScope | undefined } {
    const { scopes } = useAuth();
    const { scope, canUseGlobal, coverage, stores } = useScope();
    const storeCount = useStoreCount();
    const settingsPageStore = resolveSettingsPageStore({
        scope,
        canUseGlobal,
        coverage,
        storeCount,
        pickedStoreId,
        firstStoreId: stores.items[0]?.id,
    });
    return {
        ...settingsPageStore,
        pageScope: getSettingsPageScope({ scopes, record, storeId: pickedStoreId }),
    };
}

/**
 * True when the scope covers the given Store: the All Stores scope, or a scope in that Store.
 */
export function isStoreInScope(scope: DashboardScope | undefined, storeId: string): boolean {
    return scope?.kind === 'GLOBAL' || scope?.storeId === storeId;
}
