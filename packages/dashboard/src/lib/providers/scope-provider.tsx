import { api } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import {
    activeScopeDocument,
    scopeMarketFragment,
    scopeSellerFragment,
    scopeStoreFragment,
} from '@/vdb/graphql/scope.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import type { PagedListState } from '@/vdb/hooks/use-paged-list.js';
import { useScopeSellerList, useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import {
    alwaysWorksInAllStores,
    chooseDefaultScope,
    DashboardScope,
    getSavedScopes,
    getScopeCoverage,
    getScopeKey,
    getScopeRefusal,
    getScopeTargetKey,
    isScopeCovered,
    pickLastScope,
    readStoredScope,
    ScopeCoverage,
    toDashboardScope,
    writeStoredScope,
} from '@/vdb/utils/scope.js';
import { type QueryClient, type QueryFilters, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

/**
 * @description
 * A Store as the scope state lists it.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export type ScopeStore = ResultOf<typeof scopeStoreFragment>;
/**
 * @description
 * A Market as the scope state returns it.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export type ScopeMarket = ResultOf<typeof scopeMarketFragment>;
/**
 * @description
 * A Seller as the scope state lists it. When the name can't be read, it is the Seller's id.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export type ScopeSeller = ResultOf<typeof scopeSellerFragment>;

/**
 * @description
 * The active scope of the Dashboard and the means to change it. See {@link useScope}.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export interface ScopeContextValue {
    /** The active scope, or undefined until it is chosen. */
    scope: DashboardScope | undefined;
    /** The Store of the active scope, as the server resolved it. */
    store: ScopeStore | undefined;
    /** The Market of the active scope: the one a page picked, or the Store's default Market. */
    market: ScopeMarket | undefined;
    /** The Seller of a Seller scope. */
    seller: ScopeSeller | undefined;
    /**
     * True when the server treats the request as global: in the global scope, also with a single
     * Store, where the request names none.
     */
    isGlobal: boolean;
    /** True if the administrator has a global role assignment, so may pick the global scope. */
    canUseGlobal: boolean;
    /** What the administrator's role assignments cover. */
    coverage: ScopeCoverage;
    /**
     * Changes the scope. Queries are refetched when the scope changed. On a page with a scope of its
     * own (see {@link LocalScopeProvider}) it changes the page's scope only. It does nothing, with a
     * warning in the console, when `isScopeFixed` is true.
     */
    setScope: (scope: DashboardScope) => void;
    /**
     * True when `setScope()` can't change the scope: on a page whose own scope is fixed, and outside a
     * page with a scope of its own for an administrator who always works in all Stores, because
     * their global role assignments grant everything they may do.
     */
    isScopeFixed: boolean;
    /**
     * Picks a Market of the page's Store by code, or the Store's default Market with undefined. Only
     * on a page with a scope of its own (see {@link LocalScopeProvider}): the Dashboard's scope works
     * in the default Market of its Store.
     */
    setMarket: (marketCode: string | undefined) => void;
    /** The Stores the administrator covers, unfiltered. */
    stores: PagedListState<ScopeStore>;
    /** The Sellers the administrator covers, unfiltered. */
    sellers: PagedListState<ScopeSeller>;
    isLoading: boolean;
    /** Reloads the role assignments, the lists and the active scope, for example after a Store was created. */
    refresh: () => void;
}

export const ScopeContext = React.createContext<ScopeContextValue | undefined>(undefined);

/**
 * The queries which a change of scope doesn't refetch: the lists sent with their own scope headers
 * or none, whose result doesn't depend on the scope, and the active scope and its numbers, whose keys
 * hold the scope and so are fetched anew.
 */
const QUERY_KEYS_KEPT_ON_SCOPE_CHANGE: readonly unknown[] = [
    'scopeStores',
    'scopeSellers',
    'activeScope',
    'scopeSummary',
];

const PAGES_IN_ONE_STORE_DOCS =
    'https://docs.vendure.io/current/framework/extending-the-dashboard/creating-pages#pages-that-work-in-one-store';

function warnMarketIsFixed() {
    // eslint-disable-next-line no-console
    console.warn(
        'setMarket() was called outside a LocalScopeProvider: the Dashboard works in the default Market of its Store, which is kept. ' +
            `To let the user pick a Market, give the page a scope of its own: ${PAGES_IN_ONE_STORE_DOCS}`,
    );
}

/** From this age on, the answers about the scope are read again when a page opens. */
export const SCOPE_MAX_AGE_MS = 60_000;

const SCOPE_QUERY_KEYS: readonly unknown[] = ['activeScope', 'scopeStores', 'scopeSummary'];

/**
 * Reads the scope, its Stores and the numbers of the shop again in the background, when the last
 * answer is at least `minAgeMs` old. Another session may have created a Store since then: All Stores
 * works in the Store of an installation with one Store, and in no Store once there are several. The
 * last answer stays in use until the new one arrives, and an equal answer renders nothing again.
 */
export function refreshScope(queryClient: QueryClient, minAgeMs = 0) {
    void queryClient.refetchQueries(
        {
            type: 'active',
            predicate: query =>
                SCOPE_QUERY_KEYS.includes(query.queryKey[0]) &&
                // The first answer is still loading or failed, and loading it again would show that
                query.state.data !== undefined &&
                query.isStaleByTime(minAgeMs),
        },
        { cancelRefetch: false },
    );
}

const COUNTED_RECORDS = /^(create|delete)(Store|Market|SalesChannel|Seller|PriceList)s?$/;

/** Whether the answer of a mutation comes from one that changes the numbers of `scopeSummary`. */
export function changesScopeSummary(data: unknown): boolean {
    return typeof data === 'object' && !!data && Object.keys(data).some(name => COUNTED_RECORDS.test(name));
}

/**
 * @description
 * Holds the active scope of the Dashboard: global, a Store, or a Seller. It keeps the scope in
 * localStorage, where the API client reads it for the Store and Seller headers, and in the user
 * settings. It chooses the default scope and lists the Stores
 * and Sellers the administrator can switch to. It renders nothing of its own.
 *
 * An administrator whose global role assignments grant everything they may do always works in the
 * global scope: each page picks the Store it needs with a {@link LocalScopeProvider}.
 *
 * @docsCategory providers
 * @since 4.0.0
 */
export function ScopeProvider({ children }: Readonly<{ children: React.ReactNode }>) {
    const queryClient = useQueryClient();
    const { scopes, isAuthenticated, refreshCurrentUser } = useAuth();
    const { settings, settingsReady, setActiveScope } = useUserSettings();
    const coverage = React.useMemo(() => getScopeCoverage(scopes), [scopes]);
    const [scope, setScopeState] = React.useState<DashboardScope | undefined>(() => readStoredScope());

    // The provider's lists are never searched: the first Store and Seller choose the default scope
    const stores = useScopeStoreList(isAuthenticated);
    const sellerIds = coverage.sellerIds;
    const sellers = useScopeSellerList(isAuthenticated, coverage);

    const scopeKey = getScopeKey(scope);
    const activeScopeQuery = useQuery({
        queryKey: ['activeScope', scopeKey, isAuthenticated],
        queryFn: () => api.query(activeScopeDocument).then(result => result.activeScope),
        enabled: isAuthenticated && !!scope,
        retry: false,
    });

    /**
     * Makes the scope active: in localStorage, which the request headers are read from, and in the
     * state. It is saved in the user settings too, unless `save` is false.
     */
    const applyScope = React.useCallback(
        (next: DashboardScope | undefined, save = true) => {
            const previousKey = getScopeKey(readStoredScope());
            writeStoredScope(next);
            setScopeState(next);
            if (next && save) {
                setActiveScope(next);
            }
            // Only refetch when the headers change: setting the same scope again would make
            // every visible query flash through a fetching state for nothing.
            if (previousKey !== getScopeKey(next)) {
                const filters = {
                    predicate: query => !QUERY_KEYS_KEPT_ON_SCOPE_CHANGE.includes(query.queryKey[0]),
                } satisfies QueryFilters;
                // A query still loading with the previous headers and no data yet would be joined
                // instead of sent again, so it is cancelled first. See #5623
                void queryClient.cancelQueries(filters).then(() => queryClient.invalidateQueries(filters));
            }
        },
        [queryClient, setActiveScope],
    );

    // The Stores and Sellers the server refused in this session, such as a deleted Store. They are
    // kept until the page is reloaded.
    const [refusedKeys, setRefusedKeys] = React.useState<ReadonlySet<string>>(() => new Set());
    const firstStoreId = [...stores.items.map(s => s.id), ...coverage.storeIds].find(
        id => !refusedKeys.has(getScopeTargetKey({ kind: 'STORE', storeId: id })),
    );
    const firstSellerId = [...sellerIds, ...sellers.items.map(s => s.id)].find(
        id => !refusedKeys.has(getScopeTargetKey({ kind: 'SELLER', sellerId: id })),
    );
    const isFixedToAllStores = alwaysWorksInAllStores(coverage);
    const scopeChoiceMade = !!scopes && settingsReady && (coverage.global || !stores.isLoading);

    // Until the saved settings are read, the scope in localStorage sends the request headers, also
    // those of the settings read. The server refuses every request in a scope the administrator
    // doesn't cover, such as the global scope of an administrator of one Store, or no scope at all,
    // which it checks in the default Store. The settings would never be read, and the scope never
    // chosen. Such a scope is replaced at once with one the role assignments cover, as at login. So
    // is a Store stored by an administrator who always works in all Stores.
    React.useEffect(() => {
        if (!isAuthenticated || !scopes || settingsReady) {
            return;
        }
        const stored = readStoredScope();
        const usable = isFixedToAllStores
            ? stored?.kind === 'GLOBAL'
            : !!stored && isScopeCovered(stored, coverage) && !refusedKeys.has(getScopeTargetKey(stored));
        if (usable) {
            return;
        }
        const next = chooseDefaultScope({
            lastScope: pickLastScope(getSavedScopes(settings), coverage, refusedKeys),
            coverage,
            firstStoreId,
            firstSellerId,
        });
        if (getScopeKey(next) !== getScopeKey(stored)) {
            // The choice below saves it in the user settings once they are read
            applyScope(next, false);
        }
    }, [
        isAuthenticated,
        scopes,
        settingsReady,
        settings,
        coverage,
        isFixedToAllStores,
        refusedKeys,
        firstStoreId,
        firstSellerId,
        applyScope,
    ]);

    // Choose the scope once the role assignments, the saved settings and the first Stores are known
    React.useEffect(() => {
        if (!isAuthenticated || !scopeChoiceMade) {
            return;
        }
        const chosen = chooseDefaultScope({
            lastScope: pickLastScope(getSavedScopes(settings), coverage, refusedKeys),
            coverage,
            firstStoreId,
            firstSellerId,
        });
        if (!chosen) {
            return;
        }
        if (getScopeKey(chosen) !== getScopeKey(readStoredScope())) {
            applyScope(chosen);
            return;
        }
        if (getScopeKey(chosen) !== scopeKey) {
            setScopeState(chosen);
        }
        // The login writes the scope to localStorage only, so it is saved here
        if (getScopeKey(chosen) !== getScopeKey(toDashboardScope(settings.activeScope))) {
            setActiveScope(chosen);
        }
    }, [
        isAuthenticated,
        scopeChoiceMade,
        settings,
        coverage,
        refusedKeys,
        firstStoreId,
        firstSellerId,
        scopeKey,
        applyScope,
        setActiveScope,
    ]);

    // When the server refuses the scope, the scope is chosen again without it: a Store which was
    // deleted or is no longer covered. Other errors, such as a network error, keep the scope.
    const activeScopeError = activeScopeQuery.error;
    React.useEffect(() => {
        if (!activeScopeError || !scope) {
            return;
        }
        const isRefused = getScopeRefusal(activeScopeError, scope) === 'scope';
        if (isRefused && !refusedKeys.has(getScopeTargetKey(scope))) {
            setRefusedKeys(previous => new Set(previous).add(getScopeTargetKey(scope)));
            void queryClient.invalidateQueries({ queryKey: ['scopeStores'] });
        }
    }, [activeScopeError, scope, refusedKeys, queryClient]);

    const setScope = React.useCallback(
        (next: DashboardScope) => {
            if (!isFixedToAllStores) {
                applyScope({ ...next, marketCode: undefined });
            } else if (next.kind !== 'GLOBAL') {
                // eslint-disable-next-line no-console
                console.warn(
                    'setScope() was called outside a LocalScopeProvider: the global role of this administrator covers all they may do, so they always work in all Stores, which is kept. ' +
                        `To let them pick a Store, give the page a scope of its own: ${PAGES_IN_ONE_STORE_DOCS}`,
                );
            }
        },
        [isFixedToAllStores, applyScope],
    );

    const refresh = React.useCallback(() => {
        refreshCurrentUser();
        void queryClient.invalidateQueries({ queryKey: ['scopeStores'] });
        void queryClient.invalidateQueries({ queryKey: ['scopeSellers'] });
        void queryClient.invalidateQueries({ queryKey: ['activeScope'] });
        void queryClient.invalidateQueries({ queryKey: ['scopeSummary'] });
    }, [refreshCurrentUser, queryClient]);

    const active = activeScopeQuery.data;
    const value = React.useMemo<ScopeContextValue>(
        () => ({
            scope,
            store: active?.store ?? undefined,
            market: active?.market ?? active?.store?.defaultMarket ?? undefined,
            seller: active?.seller ?? undefined,
            isGlobal: active?.isGlobal ?? scope?.kind === 'GLOBAL',
            canUseGlobal: coverage.global,
            coverage,
            setScope,
            isScopeFixed: isFixedToAllStores,
            setMarket: warnMarketIsFixed,
            stores,
            sellers,
            isLoading: isAuthenticated && (scope ? activeScopeQuery.isPending : !scopeChoiceMade),
            refresh,
        }),
        [
            scope,
            active,
            coverage,
            isFixedToAllStores,
            setScope,
            stores,
            sellers,
            isAuthenticated,
            activeScopeQuery.isPending,
            scopeChoiceMade,
            refresh,
        ],
    );

    return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}
