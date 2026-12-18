import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { activeScopeDocument } from '@/vdb/graphql/scope.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { ScopeContext, type ScopeContextValue } from '@/vdb/providers/scope-provider.js';
import {
    DashboardScope,
    getScopeHeaders,
    getScopeKey,
    getScopeRefusal,
    isScopeCovered,
    ScopeCoverage,
    writePageStore,
} from '@/vdb/utils/scope.js';
import { QueryClient, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

/**
 * @description
 * The scope a page works in, as {@link useLocalScope} returns it inside a
 * {@link LocalScopeProvider}.
 *
 * @docsCategory hooks
 * @docsPage useLocalScope
 * @since 4.0.0
 */
export interface LocalScopeContextValue {
    /** The scope the page asked for. */
    scope: DashboardScope;
    /**
     * False when the administrator's role assignments don't cover the scope, or the server refused
     * it, for example for a deleted Store. The page then works in the Dashboard's scope, and
     * `requestHeaders` and `queryKey` are undefined.
     */
    isCovered: boolean;
    /**
     * The headers which send a request in the page's scope. Pass them as the request headers of
     * `api.query()` and `api.mutate()`. A global scope sends none of the scope headers.
     */
    requestHeaders: Record<string, string> | undefined;
    /** Add it to the query key of a query sent with `requestHeaders`, so that each scope has its own. */
    queryKey: string | undefined;
    /**
     * Why the page's scope could not be loaded: the server's refusal of its Store or Seller, which
     * sets `isCovered` to false, or of its Market, which the page then leaves out to work in the
     * Store's default Market. Undefined when the scope loaded.
     */
    error: unknown;
}

/**
 * @description
 * How to send a request in a page's scope, as {@link getLocalScopeRequest} returns it.
 *
 * @docsCategory components
 * @docsPage LocalScopeProvider
 * @since 4.0.0
 */
export interface LocalScopeRequest {
    /** The headers which send a request in the scope. */
    requestHeaders: Record<string, string>;
    /** Add it to the query key of a query sent with `requestHeaders`, so that each scope has its own. */
    queryKey: string;
}

interface ScopeRefusal {
    kind: 'scope' | 'market';
    error: unknown;
}

// The context and its hook are in separate files, so that extensions which import the hook get
// the same context instance. See packages/dashboard/AGENTS.md.
export const LocalScopeContext = React.createContext<LocalScopeContextValue | undefined>(undefined);

/**
 * The request headers of a scope: its Store, Seller and Market headers, or none of them for the
 * global scope, also when the Dashboard's own scope is a Store.
 */
function getRequestHeaders(scope: DashboardScope): Record<string, string> {
    return scope.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(scope, uiConfig.api);
}

/**
 * @description
 * The request headers and query key part of a page's scope, or undefined when there is no scope or
 * the role assignments don't cover it. {@link LocalScopeProvider} and route loaders, such as
 * {@link detailPageRouteLoader} with its `localScope` option, both use it, so that a loader
 * prefetches the query which the page then reads.
 *
 * @docsCategory components
 * @docsPage LocalScopeProvider
 * @since 4.0.0
 */
export function getLocalScopeRequest(
    scope: DashboardScope | undefined,
    coverage: ScopeCoverage,
): LocalScopeRequest | undefined {
    if (!scope || !isScopeCovered(scope, coverage)) {
        return undefined;
    }
    return { requestHeaders: getRequestHeaders(scope), queryKey: `local-scope:${getScopeKey(scope)}` };
}

/**
 * The query of a scope's Store, Market and Seller. It has the same key as the query of the
 * Dashboard's own scope, as the result is the same for the same scope.
 */
function scopeQueryOptions(
    scope: DashboardScope | undefined,
    requestHeaders: Record<string, string> | undefined,
    isAuthenticated: boolean,
) {
    return queryOptions({
        queryKey: ['activeScope', getScopeKey(scope), isAuthenticated],
        queryFn: () => api.query(activeScopeDocument, {}, requestHeaders).then(result => result.activeScope),
        retry: false,
        // The query client keeps the previous data by default. The Store and Market of the scope
        // before would then show as those of the new one, which is no longer loading.
        placeholderData: undefined,
    });
}

/**
 * What the server refused of a scope, as the query cache holds it once a route loader or the
 * provider asked for the scope: its Store or Seller, or its Market.
 */
function getCachedRefusal(
    queryClient: QueryClient,
    scope: DashboardScope,
    isAuthenticated: boolean,
): ScopeRefusal | undefined {
    const refusalOf = (candidate: DashboardScope): ScopeRefusal | undefined => {
        const error = queryClient.getQueryState(
            scopeQueryOptions(candidate, undefined, isAuthenticated).queryKey,
        )?.error;
        const kind = error ? getScopeRefusal(error, candidate) : undefined;
        return kind ? { kind, error } : undefined;
    };
    // After a refused Market, the scope without it may be refused too
    const storeRefusal = scope.marketCode ? refusalOf({ ...scope, marketCode: undefined }) : undefined;
    return storeRefusal?.kind === 'scope' ? storeRefusal : refusalOf(scope);
}

/**
 * @description
 * Loads a page's scope before the page renders, for a route loader, and returns how the page will
 * send its requests, as {@link LocalScopeProvider} then does. A Store or Seller which the server
 * refuses, such as a deleted Store, gives undefined: the page works in the Dashboard's scope. A
 * refused Market is left out.
 *
 * @docsCategory components
 * @docsPage LocalScopeProvider
 * @since 4.0.0
 */
export async function loadLocalScope(
    queryClient: QueryClient,
    scope: DashboardScope | undefined,
    coverage: ScopeCoverage,
    isAuthenticated: boolean,
): Promise<LocalScopeRequest | undefined> {
    const request = getLocalScopeRequest(scope, coverage);
    if (!scope || !request) {
        return undefined;
    }
    try {
        await queryClient.ensureQueryData(scopeQueryOptions(scope, request.requestHeaders, isAuthenticated));
        return request;
    } catch (error) {
        const kind = getScopeRefusal(error, scope);
        if (kind === 'market') {
            return loadLocalScope(
                queryClient,
                { ...scope, marketCode: undefined },
                coverage,
                isAuthenticated,
            );
        }
        // Another error, such as a network error, keeps the scope, as the provider does
        return kind === 'scope' ? undefined : request;
    }
}

/**
 * @description
 * The props of {@link LocalScopeProvider}.
 *
 * @docsCategory components
 * @docsPage LocalScopeProvider
 * @since 4.0.0
 */
export interface LocalScopeProviderProps {
    /**
     * The scope of the page, or undefined to work in the scope around it: the Dashboard's, or the
     * scope of an enclosing `LocalScopeProvider`.
     */
    scope: DashboardScope | undefined;
    /**
     * Called when something on the page picks another scope, such as `setScope()` of
     * {@link useScope} or a {@link PickAStorePrompt}. Keep the scope in the page's URL, so that a
     * link to the page opens it in the same scope. Leave it out when the page's scope is fixed, such
     * as the Store of the record the page shows.
     */
    onScopeChange?: (scope: DashboardScope) => void;
    children: React.ReactNode;
}

/**
 * Returns the same object for equal scopes, which callers usually pass as a new object on every
 * render, so that it can be a dependency.
 */
function useStableScope(scope: DashboardScope | undefined): DashboardScope | undefined {
    const ref = React.useRef(scope);
    if (getScopeKey(ref.current) !== getScopeKey(scope)) {
        ref.current = scope;
    }
    return ref.current;
}

/**
 * @description
 * Makes a part of the Dashboard work in a scope of its own: a Store and Market, a Seller, or the
 * global scope. Inside it, {@link useScope}, {@link usePermissions} and
 * {@link useDashboardUserContext} return that scope, its Store and its Market, and the lists and
 * detail pages send their requests in it. The rest of the Dashboard keeps its scope.
 *
 * A scope which the administrator's role assignments don't cover is not used: the page works in
 * the Dashboard's scope, and {@link useLocalScope} returns `isCovered: false`.
 *
 * Requests which a component sends itself with `api.query()` or `api.mutate()` use the Dashboard's
 * scope. Send them with {@link useScopedApi} to use the page's scope.
 *
 * @example
 * ```tsx
 * const { store } = Route.useSearch();
 * const navigate = Route.useNavigate();
 *
 * <LocalScopeProvider
 *     scope={store ? { kind: 'STORE', storeId: store } : undefined}
 *     onScopeChange={next => navigate({ search: prev => ({ ...prev, store: next.storeId }) })}
 * >
 *     <OrderList />
 * </LocalScopeProvider>
 * ```
 *
 * @docsCategory components
 * @docsPage LocalScopeProvider
 * @docsWeight 0
 * @since 4.0.0
 */
export function LocalScopeProvider({ scope, onScopeChange, children }: Readonly<LocalScopeProviderProps>) {
    const outer = useScope();
    // The scope of an enclosing page, such as the product page around its variants table
    const outerLocal = React.useContext(LocalScopeContext);
    const { isAuthenticated } = useAuth();
    const queryClient = useQueryClient();
    const requested = useStableScope(scope);
    // What the server refused of the requested scope, as the provider or a route loader asked for it
    const [refusals, setRefusals] = React.useState<Record<string, ScopeRefusal>>({});
    const requestedKey = getScopeKey(requested);
    const pinned = requested ? refusals[requestedKey] : undefined;
    const cached =
        requested && pinned?.kind !== 'scope'
            ? getCachedRefusal(queryClient, requested, isAuthenticated)
            : undefined;
    const refusal = cached ?? pinned;
    // A refused query leaves the cache once nothing reads it, so the provider keeps what it said
    React.useEffect(() => {
        if (cached && cached.kind !== pinned?.kind) {
            setRefusals(previous => ({ ...previous, [requestedKey]: cached }));
        }
    }, [cached, pinned, requestedKey]);
    const refusalKind = refusal?.kind;
    // The requested scope without what the server refused: a refused Store or Seller leaves the page
    // in the Dashboard's scope, and a refused Market is left out, as the Dashboard's own scope does

    const candidate = React.useMemo(() => {
        if (!requested || refusalKind === 'scope') {
            return undefined;
        }
        return refusalKind === 'market' ? { ...requested, marketCode: undefined } : requested;
    }, [requested, refusalKind]);
    const request = React.useMemo(
        () => getLocalScopeRequest(candidate, outer.coverage),
        [candidate, outer.coverage],
    );
    const activeScope = request ? candidate : undefined;

    const resolved = useQuery({
        ...scopeQueryOptions(activeScope, request?.requestHeaders, isAuthenticated),
        enabled: isAuthenticated && !!activeScope,
    });

    const scopeError = resolved.error;

    // Without a scope of its own, the provider keeps the enclosing page's scope: `useScope()` gives
    // the enclosing page's scope, so the requests must be sent in it too
    const local = React.useMemo<LocalScopeContextValue | undefined>(
        () =>
            requested
                ? {
                      scope: requested,
                      isCovered: !!request,
                      requestHeaders: request?.requestHeaders,
                      queryKey: request?.queryKey,
                      error: refusal?.error ?? scopeError ?? undefined,
                  }
                : outerLocal,
        [requested, request, refusal, scopeError, outerLocal],
    );

    // Inside the page, a change of scope changes the page's scope, never the Dashboard's, also
    // while the page works in the Dashboard's scope because its own was refused
    const setScope = React.useCallback(
        (next: DashboardScope) => {
            if (onScopeChange) {
                onScopeChange(next);
                return;
            }
            // eslint-disable-next-line no-console
            console.warn(
                'setScope() was called inside a LocalScopeProvider without onScopeChange: this page works in a fixed scope, which is kept.',
            );
        },
        [onScopeChange],
    );
    const pageScope = requested ?? outer.scope;
    const setMarket = React.useCallback(
        (marketCode: string | undefined) => {
            if (pageScope?.storeId) {
                setScope({ ...pageScope, marketCode: marketCode || undefined });
            }
        },
        [pageScope, setScope],
    );

    const data = resolved.data;
    const isPending = resolved.isPending;
    const pageStore = data?.store;
    React.useEffect(() => {
        if (pageStore) {
            writePageStore(pageStore);
        }
    }, [pageStore]);
    const value = React.useMemo<ScopeContextValue>(
        () =>
            activeScope
                ? {
                      ...outer,
                      scope: activeScope,
                      store: data?.store ?? undefined,
                      market: data?.market ?? data?.store?.defaultMarket ?? undefined,
                      seller: data?.seller ?? undefined,
                      isGlobal: data?.isGlobal ?? activeScope.kind === 'GLOBAL',
                      setScope,
                      setMarket,
                      isLoading: isPending,
                  }
                : { ...outer, setScope, setMarket },
        [outer, activeScope, data, setScope, setMarket, isPending],
    );

    return (
        <LocalScopeContext.Provider value={local}>
            <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>
        </LocalScopeContext.Provider>
    );
}
