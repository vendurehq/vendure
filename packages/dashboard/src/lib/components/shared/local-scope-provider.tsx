import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { activeScopeDocument } from '@/vdb/graphql/scope.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { ScopeContext, type ScopeContextValue } from '@/vdb/providers/scope-provider.js';
import { DashboardScope, getScopeHeaders, getScopeKey, isScopeCovered } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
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
     * False when the administrator's role assignments don't cover the scope. The page then works
     * in the Dashboard's scope, and `requestHeaders` and `queryKey` are undefined.
     */
    isCovered: boolean;
    /**
     * The headers which send a request in the page's scope. Pass them as the request headers of
     * `api.query()` and `api.mutate()`. A global scope sends none of the scope headers.
     */
    requestHeaders: Record<string, string> | undefined;
    /** Add it to the query key of a query sent with `requestHeaders`, so that each scope has its own. */
    queryKey: string | undefined;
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
 * The props of {@link LocalScopeProvider}.
 *
 * @docsCategory components
 * @docsPage LocalScopeProvider
 * @since 4.0.0
 */
export interface LocalScopeProviderProps {
    /** The scope of the page, or undefined to work in the Dashboard's scope. */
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
 * scope unless they pass the `requestHeaders` of {@link useLocalScope}.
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
    const { isAuthenticated } = useAuth();
    const requested = useStableScope(scope);
    const isCovered = !!requested && isScopeCovered(requested, outer.coverage);
    const activeScope = isCovered ? requested : undefined;
    const activeKey = getScopeKey(activeScope);

    // The same query and key as the Dashboard's own scope: the result is the same for the same scope
    const resolved = useQuery({
        queryKey: ['activeScope', activeKey, isAuthenticated],
        queryFn: () =>
            api
                .query(activeScopeDocument, {}, activeScope && getRequestHeaders(activeScope))
                .then(result => result.activeScope),
        enabled: isAuthenticated && !!activeScope,
        retry: false,
        placeholderData: undefined,
    });

    const local = React.useMemo<LocalScopeContextValue | undefined>(
        () =>
            requested && {
                scope: requested,
                isCovered: !!activeScope,
                requestHeaders: activeScope ? getRequestHeaders(activeScope) : undefined,
                queryKey: activeScope ? `local-scope:${getScopeKey(activeScope)}` : undefined,
            },
        [requested, activeScope],
    );

    // Inside the page, a change of scope changes the page's scope, never the Dashboard's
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
    const setMarket = React.useCallback(
        (marketCode: string | undefined) => {
            if (activeScope?.storeId) {
                setScope({ ...activeScope, marketCode: marketCode || undefined });
            }
        },
        [activeScope, setScope],
    );

    const data = resolved.data;
    const isPending = resolved.isPending;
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
                : outer,
        [outer, activeScope, data, setScope, setMarket, isPending],
    );

    return (
        <LocalScopeContext.Provider value={local}>
            <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>
        </LocalScopeContext.Provider>
    );
}
