import { LS_KEY_ACTIVE_SCOPE } from '../storage-keys.js';

import type { UserScopes } from './permissions-in-store.js';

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
 * a Store too when the Seller works in one. The Market is only sent with a Store. Without one,
 * the server uses the Store's default Market.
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

const SCOPE_KINDS: readonly DashboardScopeKind[] = ['GLOBAL', 'STORE', 'SELLER'];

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
    return {
        global: scopes.global.length > 0,
        storeIds: scopes.stores.filter(entry => entry.permissions.length).map(entry => entry.storeId),
        sellerIds: (scopes.sellers ?? [])
            .filter(entry => entry.permissions.length)
            .map(entry => entry.sellerId),
    };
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
 * Chooses the scope to work in: the last one used, if the administrator still covers it;
 * otherwise the global scope for an administrator with a global assignment; otherwise the first
 * Store; otherwise the first Seller. A scope with a Store is never global on the server, so a
 * global administrator defaults to the global scope.
 *
 * With a single Store (`soleStoreId`), a global administrator works in the global scope, which
 * sends no Store header: the server gives a global context the only Store, and a request which
 * names that Store would be a Store context instead, which is not global. A Store scope with a
 * Market of its own is kept, as only a Store scope sends a Market.
 */
export function chooseDefaultScope(input: {
    lastScope: DashboardScope | undefined;
    coverage: ScopeCoverage;
    firstStoreId: string | undefined;
    firstSellerId: string | undefined;
    soleStoreId?: string;
}): DashboardScope | undefined {
    const { lastScope, coverage, firstStoreId, firstSellerId, soleStoreId } = input;
    if (lastScope && isScopeCovered(lastScope, coverage)) {
        return isSoleStoreScope(lastScope, coverage, soleStoreId) ? { kind: 'GLOBAL' } : lastScope;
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
 * True for a Store scope of the only Store, without a Market of its own, which a global
 * administrator replaces by the global scope. See {@link chooseDefaultScope}.
 */
function isSoleStoreScope(
    scope: DashboardScope,
    coverage: ScopeCoverage,
    soleStoreId: string | undefined,
): boolean {
    return (
        coverage.global &&
        !!soleStoreId &&
        scope.kind === 'STORE' &&
        scope.storeId === soleStoreId &&
        !scope.sellerId &&
        !scope.marketCode
    );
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

function parseScope(value: unknown): DashboardScope | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const { kind, storeId, sellerId, marketCode } = value as Record<string, unknown>;
    if (!SCOPE_KINDS.includes(kind as DashboardScopeKind)) {
        return undefined;
    }
    const optionalString = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return {
        kind: kind as DashboardScopeKind,
        storeId: optionalString(storeId),
        sellerId: optionalString(sellerId),
        marketCode: optionalString(marketCode),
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
 * Writes the active scope to localStorage, or removes it.
 */
export function writeStoredScope(scope: DashboardScope | undefined): void {
    try {
        if (scope) {
            localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify(scope));
        } else {
            localStorage.removeItem(LS_KEY_ACTIVE_SCOPE);
        }
    } catch (e) {
        console.error('Failed to store the active scope in localStorage', e);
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
 * Chooses the scope to log in to, before the Stores are loaded: the first saved scope (see
 * {@link getSavedScopes}) which is still covered, otherwise the global scope for a global admin,
 * otherwise the first Store or Seller of the role assignments.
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

/**
 * The scopes saved by an earlier session, in order of preference: in the user settings, which
 * follow the administrator across browsers, in localStorage, and the active Channel of a
 * Dashboard before 4.0.0, whose id is its Store's id.
 */
export function getSavedScopes(settings: {
    activeScope?: unknown;
    activeChannelId?: unknown;
}): Array<DashboardScope | undefined> {
    const legacyChannelId =
        typeof settings.activeChannelId === 'string' && settings.activeChannelId
            ? settings.activeChannelId
            : undefined;
    return [
        toDashboardScope(settings.activeScope),
        readStoredScope(),
        legacyChannelId ? { kind: 'STORE', storeId: legacyChannelId } : undefined,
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
