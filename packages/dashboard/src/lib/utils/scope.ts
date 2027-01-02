import { LS_KEY_ACTIVE_SCOPE, LS_KEY_PAGE_STORE } from '../storage-keys.js';

import type { UserScopes } from './scope-permissions.js';

/**
 * @description
 * The kind of scope the Dashboard works in: every Store (`GLOBAL`), one Store, or one Seller.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export type DashboardScopeKind = 'GLOBAL' | 'STORE' | 'SELLER';

/**
 * @description
 * The scope the Dashboard works in, which it sends with every Admin API request as the Store,
 * Seller and Market headers. A Store scope names its Store. A Seller scope names its Seller, and
 * a Store too when the Seller works in one. Only the scope of a page can name a Market, together
 * with a Store. Without one, the server uses the Store's default Market.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export interface DashboardScope {
    kind: DashboardScopeKind;
    storeId?: string;
    sellerId?: string;
    marketCode?: string;
}

/**
 * @description
 * What the role assignments of the active administrator cover, from `me { scopes }`. A global
 * assignment covers the global scope and every Store and Seller.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export interface ScopeCoverage {
    global: boolean;
    storeIds: string[];
    sellerIds: string[];
    /**
     * True when an assignment in a Store or for a Seller grants a permission which the global
     * assignments don't. The administrator then picks where they work, as the global scope checks
     * the global assignments only. Never set without a global assignment.
     */
    extendsGlobal?: boolean;
}

/**
 * @description
 * The names of the scope headers, from `apiOptions` of the server's VendureConfig, or the
 * DashboardPlugin's `api` options.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export interface ScopeHeaderKeys {
    storeHeaderKey: string;
    sellerHeaderKey: string;
    marketCodeKey: string;
}

/**
 * The code of the error the server returns for a Market header which names no Market of the Store.
 */
const MARKET_NOT_FOUND_CODE = 'core.market-code-not-found';

/** The code of the error the server returns when a request in all Stores needs one Store. */
const STORE_REQUIRED_CODE = 'core.request-context-global-without-store';

const SCOPE_KINDS: readonly DashboardScopeKind[] = ['GLOBAL', 'STORE', 'SELLER'];

/**
 * True when a scope has no Store: All Stores with several Stores, or a Seller scope without a Store.
 * `store` is the Store the server resolved, which it also does for All Stores with a single Store. A
 * scope which names its Store has one while that Store is still loading.
 */
export function isWithoutStore({
    scope,
    store,
}: Readonly<{ scope: DashboardScope | undefined; store: unknown }>): boolean {
    return !store && !scope?.storeId;
}

/**
 * True when a list has no Store whose prices and stock it can show. All Stores counts as without a
 * Store here, also with a single Store, which the server then uses: the list holds the records of
 * every Store and asks to pick one. That is the difference from {@link isWithoutStore}.
 */
export function isWithoutListStore({
    scope,
    store,
}: Readonly<{ scope: DashboardScope | undefined; store: unknown }>): boolean {
    return scope?.kind === 'GLOBAL' || isWithoutStore({ scope, store });
}

/**
 * Returns the scope in a form which is equal for equal scopes, so that a change of scope can be
 * told from setting the same one again.
 */
export function getScopeKey(scope: DashboardScope | undefined): string {
    if (!scope) {
        return '';
    }
    return [scope.kind, scope.storeId ?? '', scope.sellerId ?? '', scope.marketCode ?? ''].join(':');
}

/**
 * Returns what the role assignments cover. An assignment with no permission covers nothing.
 */
export function getScopeCoverage(scopes: UserScopes | undefined): ScopeCoverage {
    if (!scopes) {
        return { global: false, storeIds: [], sellerIds: [] };
    }
    const global = scopes.global.length > 0;
    const coverage: ScopeCoverage = {
        global,
        storeIds: scopes.stores.filter(entry => entry.permissions.length).map(entry => entry.storeId),
        sellerIds: (scopes.sellers ?? [])
            .filter(entry => entry.permissions.length)
            .map(entry => entry.sellerId),
    };
    return global && grantsMoreThanGlobal(scopes) ? { ...coverage, extendsGlobal: true } : coverage;
}

/** Whether a Store or Seller assignment grants a permission which the global assignments don't. */
function grantsMoreThanGlobal({ global, stores, sellers = [] }: UserScopes): boolean {
    const globalPermissions = new Set(global);
    return (
        !globalPermissions.has('SuperAdmin') &&
        [...stores, ...sellers].some(({ permissions }) =>
            permissions.some(permission => !globalPermissions.has(permission)),
        )
    );
}

/**
 * True for an administrator whose global role assignments grant everything they may do. They always
 * work in the global scope, and each page picks the Store it needs. The global scope checks the global
 * assignments only, so an administrator who may do more in a Store chooses where they work.
 */
export function alwaysWorksInAllStores(coverage: ScopeCoverage): boolean {
    return coverage.global && !coverage.extendsGlobal;
}

/**
 * True if the administrator may work in the scope. A Seller scope in a Store is covered by the
 * Seller's assignment: the server checks that the Seller sells in the Store.
 */
export function isScopeCovered(scope: DashboardScope, coverage: ScopeCoverage): boolean {
    switch (scope.kind) {
        case 'GLOBAL':
            return coverage.global;
        case 'STORE':
            return !!scope.storeId && (coverage.global || coverage.storeIds.includes(scope.storeId));
        case 'SELLER':
            return !!scope.sellerId && (coverage.global || coverage.sellerIds.includes(scope.sellerId));
        default:
            return false;
    }
}

/**
 * True when a page offers the choice of a Store, with a `ScopeStorePicker` or the Store filter of a
 * list: to an administrator of several Stores or with a global role assignment. An administrator of
 * one Store has nothing to pick, and a Seller sees their own records.
 */
export function canPickScopeStore(scope: DashboardScope | undefined, coverage: ScopeCoverage): boolean {
    return scope?.kind !== 'SELLER' && (coverage.global || coverage.storeIds.length > 1);
}

/**
 * True when the administrator chooses the scope they work in, so the sidebar shows "Working as": for
 * several Stores or Sellers, and for all Stores next to a Store or Seller where they may do more. See
 * {@link alwaysWorksInAllStores}.
 */
export function canSwitchScope(coverage: ScopeCoverage): boolean {
    return coverage.global
        ? !alwaysWorksInAllStores(coverage)
        : coverage.storeIds.length + coverage.sellerIds.length > 1;
}

/**
 * Chooses the scope to work in: the global scope for an administrator who
 * {@link alwaysWorksInAllStores}. Any other administrator works in the last scope used, if they still
 * cover it; otherwise in the global scope with a global assignment; otherwise in the first Store;
 * otherwise in the first Seller.
 */
export function chooseDefaultScope(input: {
    lastScope: DashboardScope | undefined;
    coverage: ScopeCoverage;
    firstStoreId: string | undefined;
    firstSellerId: string | undefined;
}): DashboardScope | undefined {
    const { lastScope, coverage, firstStoreId, firstSellerId } = input;
    if (!alwaysWorksInAllStores(coverage) && lastScope && isScopeCovered(lastScope, coverage)) {
        return lastScope;
    }
    if (coverage.global) {
        return { kind: 'GLOBAL' };
    }
    if (firstStoreId) {
        return { kind: 'STORE', storeId: firstStoreId };
    }
    if (firstSellerId) {
        return { kind: 'SELLER', sellerId: firstSellerId };
    }
    return undefined;
}

/**
 * Returns the request headers of the scope. A global scope sends none.
 */
export function getScopeHeaders(
    scope: DashboardScope | undefined,
    keys: ScopeHeaderKeys,
): Record<string, string> {
    const headers: Record<string, string> = {};
    if (!scope || scope.kind === 'GLOBAL') {
        return headers;
    }
    if (scope.kind === 'SELLER' && scope.sellerId) {
        headers[keys.sellerHeaderKey] = scope.sellerId;
    }
    if (scope.storeId) {
        headers[keys.storeHeaderKey] = scope.storeId;
        if (scope.marketCode) {
            headers[keys.marketCodeKey] = scope.marketCode;
        }
    }
    return headers;
}

/**
 * Reads a saved scope, without its Market: a Dashboard which picked one in the sidebar saved it, and
 * nothing could change it now. The Dashboard's scope works in the default Market of its Store.
 */
function parseScope(value: unknown): DashboardScope | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const { kind, storeId, sellerId } = value as Record<string, unknown>;
    if (!SCOPE_KINDS.includes(kind as DashboardScopeKind)) {
        return undefined;
    }
    const optionalString = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return {
        kind: kind as DashboardScopeKind,
        storeId: optionalString(storeId),
        sellerId: optionalString(sellerId),
    };
}

/**
 * Reads the active scope from localStorage, where `api.ts` reads it for the request headers.
 */
export function readStoredScope(): DashboardScope | undefined {
    try {
        const raw = localStorage.getItem(LS_KEY_ACTIVE_SCOPE);
        return raw ? parseScope(JSON.parse(raw)) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Writes the active scope to localStorage, or removes it with the Store of the last page, as at logout.
 */
export function writeStoredScope(scope: DashboardScope | undefined): void {
    try {
        if (scope) {
            localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify(scope));
        } else {
            localStorage.removeItem(LS_KEY_ACTIVE_SCOPE);
            localStorage.removeItem(LS_KEY_PAGE_STORE);
        }
    } catch (e) {
        console.error('Failed to store the active scope in localStorage', e);
    }
}

/**
 * Reads the Store a page last worked in, which names the Store while it loads again. Its code may
 * have changed since.
 */
export function readPageStore(): { id: string; code: string } | undefined {
    try {
        const { id, code } = JSON.parse(localStorage.getItem(LS_KEY_PAGE_STORE) ?? '{}');
        return typeof id === 'string' && typeof code === 'string' ? { id, code } : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Remembers the Store a page works in, for {@link readPageStore}.
 */
export function writePageStore({ id, code }: { id: string; code: string }): void {
    try {
        localStorage.setItem(LS_KEY_PAGE_STORE, JSON.stringify({ id, code }));
    } catch {
        // Without it, the page names the Store by its id until the Store is loaded
    }
}

/**
 * Reads a scope saved in the user settings, which may come from another version of the Dashboard.
 */
export function toDashboardScope(value: unknown): DashboardScope | undefined {
    return parseScope(value);
}

/**
 * Returns the key of the Store or Seller a scope names, without its Market, to tell which scopes
 * the server refused.
 */
export function getScopeTargetKey(scope: DashboardScope): string {
    return getScopeKey({ kind: scope.kind, storeId: scope.storeId, sellerId: scope.sellerId });
}

/**
 * Returns the first saved scope which the administrator still covers and the server did not
 * refuse. The candidates are in order of preference: the scope saved in the user settings, the one
 * in localStorage, and the active Channel of a Dashboard before 4.0.0.
 */
export function pickLastScope(
    candidates: ReadonlyArray<DashboardScope | undefined>,
    coverage: ScopeCoverage,
    refusedKeys: ReadonlySet<string> = new Set(),
): DashboardScope | undefined {
    return candidates.find(
        (candidate): candidate is DashboardScope =>
            !!candidate &&
            isScopeCovered(candidate, coverage) &&
            !refusedKeys.has(getScopeTargetKey(candidate)),
    );
}

/**
 * Chooses the scope to log in to, before the Stores are loaded, as {@link chooseDefaultScope} does:
 * with the first saved scope (see {@link getSavedScopes}) which is still covered, and the first
 * Store and Seller of the role assignments.
 */
export function chooseLoginScope(
    scopes: UserScopes | undefined,
    savedScopes: ReadonlyArray<DashboardScope | undefined>,
): DashboardScope | undefined {
    const coverage = getScopeCoverage(scopes);
    return chooseDefaultScope({
        lastScope: pickLastScope(savedScopes, coverage),
        coverage,
        firstStoreId: coverage.storeIds[0],
        firstSellerId: coverage.sellerIds[0],
    });
}

type GraphQLErrorLike = { extensions?: { code?: unknown; vendureCode?: unknown } };

/** The length of the path of an error in a root field of a query, such as `['activeScope']`. */
const ROOT_FIELD_PATH_LENGTH = 1;

/**
 * Tells whether the server refused the scope of a request: `'scope'` when the administrator does
 * not cover its Store or Seller, or it does not exist, and `'market'` when the Store has no Market
 * with the scope's code (the error `core.market-code-not-found`). Any other error, such as a
 * network error or another server error, is not a refusal. Neither is an error in a field of the
 * result, such as a field the administrator lacks the permission to read.
 */
export function getScopeRefusal(
    error: unknown,
    scope: DashboardScope | undefined,
): 'scope' | 'market' | undefined {
    const requestError = error as
        | (GraphQLErrorLike & { fieldErrors?: Array<GraphQLErrorLike & { path?: readonly unknown[] }> })
        | null;
    // A refused scope fails the query's root field, or the whole request with no path
    const scopeError = requestError?.fieldErrors
        ? requestError.fieldErrors.find(e => (e.path?.length ?? 0) <= ROOT_FIELD_PATH_LENGTH)
        : requestError;
    const extensions = scopeError?.extensions;
    if (extensions?.code === 'FORBIDDEN' || extensions?.code === 'ENTITY_NOT_FOUND') {
        return 'scope';
    }
    if (scope?.marketCode && extensions?.vendureCode === MARKET_NOT_FOUND_CODE) {
        return 'market';
    }
    return undefined;
}

/** Whether a request failed because it was sent in all Stores, and reads or writes a value of one Store. */
export function isStoreRequiredError(error: unknown): boolean {
    const { fieldErrors, extensions } = (error ?? {}) as GraphQLErrorLike & {
        fieldErrors?: GraphQLErrorLike[];
    };
    return [extensions, ...(fieldErrors ?? []).map(fieldError => fieldError.extensions)].some(
        candidate => candidate?.vendureCode === STORE_REQUIRED_CODE,
    );
}

/**
 * The scopes saved by an earlier session, in order of preference: in the user settings, which
 * follow the administrator across browsers, in localStorage, and the active Channel of a
 * Dashboard before 4.0.0, whose id is its Store's id.
 */
export function getSavedScopes(settings: {
    activeScope?: unknown;
    activeChannelId?: unknown;
}): Array<DashboardScope | undefined> {
    const { activeScope, activeChannelId } = settings;
    return [
        toDashboardScope(activeScope),
        readStoredScope(),
        typeof activeChannelId === 'string' && activeChannelId
            ? { kind: 'STORE', storeId: activeChannelId }
            : undefined,
    ];
}

/**
 * The Store header of a query of the Stores the administrator covers, which lists them whatever
 * the active scope. The server checks a request which names no Store in the default Store, which
 * an administrator without a global role assignment may not cover, so they send it in the first
 * Store they cover. Undefined for a global admin and for an admin of no Store, who send it
 * without a scope.
 */
export function getStoreListHeaders(
    coverage: ScopeCoverage,
    storeHeaderKey: string,
): Record<string, string> | undefined {
    const firstStoreId = coverage.storeIds[0];
    return coverage.global || !firstStoreId ? undefined : { [storeHeaderKey]: firstStoreId };
}
