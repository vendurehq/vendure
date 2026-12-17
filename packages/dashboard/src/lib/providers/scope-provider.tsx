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
import { type QueryFilters, useQuery, useQueryClient } from '@tanstack/react-query';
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
    /** The Market of the active scope: the one picked, or the Store's default Market. */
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
    /** Changes the scope. Queries are refetched when the scope changed. */
    setScope: (scope: DashboardScope) => void;
    /** Picks a Market of the active Store by code, or the Store's default Market with undefined. */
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
 * or none, whose result doesn't depend on the scope, and the active scope, whose key holds the
 * scope and so is fetched anew.
 */
const QUERY_KEYS_KEPT_ON_SCOPE_CHANGE: readonly unknown[] = ['scopeStores', 'scopeSellers', 'activeScope'];

/**
 * @description
 * Holds the active scope of the Dashboard: global, a Store, or a Seller, with a Market of the
 * Store. It keeps the scope in localStorage, where the API client reads it for the Store, Seller
 * and Market headers, and in the user settings. It chooses the default scope and lists the Stores
 * and Sellers the administrator can switch to. It renders nothing of its own.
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

    // The Stores and Sellers the server refused in this session, such as a deleted Store, and the
    // scopes whose Market it refused. They are kept until the page is reloaded.
    const [refusedKeys, setRefusedKeys] = React.useState<ReadonlySet<string>>(() => new Set());
    const [refusedMarketKeys, setRefusedMarketKeys] = React.useState<ReadonlySet<string>>(() => new Set());
    const firstStoreId = [...stores.items.map(s => s.id), ...coverage.storeIds].find(
        id => !refusedKeys.has(getScopeTargetKey({ kind: 'STORE', storeId: id })),
    );
    const firstSellerId = [...sellerIds, ...sellers.items.map(s => s.id)].find(
        id => !refusedKeys.has(getScopeTargetKey({ kind: 'SELLER', sellerId: id })),
    );
    const scopeChoiceMade = !!scopes && settingsReady && !stores.isLoading;
    // The only Store the administrator can list, for the scope saved by a Dashboard before 4.0.0. A
    // global administrator sees every Store, so it is the installation's only Store; the Stores of
    // another administrator are those they are assigned to.
    const soleStoreId = stores.totalItems === 1 ? stores.items[0]?.id : undefined;
    const severalStores = stores.totalItems > 1;

    // Until the saved settings are read, the scope in localStorage sends the request headers, also
    // those of the settings read. The server refuses every request in a scope the administrator
    // doesn't cover, such as the global scope of an administrator of one Store, or no scope at all,
    // which it checks in the default Store. The settings would never be read, and the scope never
    // chosen. Such a scope is replaced at once with one the role assignments cover, as at login.
    React.useEffect(() => {
        if (!isAuthenticated || !scopes || settingsReady) {
            return;
        }
        const stored = readStoredScope();
        const usable = stored
            ? isScopeCovered(stored, coverage) && !refusedKeys.has(getScopeTargetKey(stored))
            : coverage.global;
        if (usable) {
            return;
        }
        const lastScope = pickLastScope(getSavedScopes(settings), coverage, refusedKeys);
        // A global administrator's requests need no scope: the choice below waits for the Stores
        const next = coverage.global
            ? lastScope
            : chooseDefaultScope({ lastScope, coverage, firstStoreId, firstSellerId, severalStores });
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
        refusedKeys,
        firstStoreId,
        firstSellerId,
        severalStores,
        applyScope,
    ]);

    // Choose the scope once the role assignments, the saved settings and the first Stores are known
    React.useEffect(() => {
        if (!isAuthenticated || !scopeChoiceMade) {
            return;
        }
        const savedScope = pickLastScope(getSavedScopes(settings, soleStoreId), coverage, refusedKeys);
        // A refused Market is dropped for this session, but stays saved
        const lastScope =
            savedScope && refusedMarketKeys.has(getScopeKey(savedScope))
                ? { ...savedScope, marketCode: undefined }
                : savedScope;
        const chosen = chooseDefaultScope({
            lastScope,
            coverage,
            firstStoreId,
            firstSellerId,
            severalStores,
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
        // The login writes the scope to localStorage only, so it is saved here. A scope whose
        // Market was refused stays saved as it is.
        const settingsKey = getScopeKey(toDashboardScope(settings.activeScope));
        if (getScopeKey(chosen) !== settingsKey && !refusedMarketKeys.has(settingsKey)) {
            setActiveScope(chosen);
        }
    }, [
        isAuthenticated,
        scopeChoiceMade,
        settings,
        coverage,
        refusedKeys,
        refusedMarketKeys,
        firstStoreId,
        firstSellerId,
        soleStoreId,
        severalStores,
        scopeKey,
        applyScope,
        setActiveScope,
    ]);

    // When the server refuses the scope, the scope is chosen again without it: a Store which was
    // deleted or is no longer covered, or a Market the Store doesn't have. Other errors, such as a
    // network error, keep the scope.
    const activeScopeError = activeScopeQuery.error;
    React.useEffect(() => {
        if (!activeScopeError || !scope) {
            return;
        }
        const refusal = getScopeRefusal(activeScopeError, scope);
        if (refusal === 'market') {
            setRefusedMarketKeys(previous => new Set(previous).add(getScopeKey(scope)));
            applyScope({ ...scope, marketCode: undefined }, false);
        } else if (refusal === 'scope' && !refusedKeys.has(getScopeTargetKey(scope))) {
            setRefusedKeys(previous => new Set(previous).add(getScopeTargetKey(scope)));
            void queryClient.invalidateQueries({ queryKey: ['scopeStores'] });
        }
    }, [activeScopeError, scope, refusedKeys, applyScope, queryClient]);

    const setScope = React.useCallback((next: DashboardScope) => applyScope(next), [applyScope]);
    const setMarket = React.useCallback(
        (marketCode: string | undefined) => {
            if (scope?.storeId) {
                applyScope({ ...scope, marketCode: marketCode || undefined });
            }
        },
        [scope, applyScope],
    );

    const refresh = React.useCallback(() => {
        refreshCurrentUser();
        void queryClient.invalidateQueries({ queryKey: ['scopeStores'] });
        void queryClient.invalidateQueries({ queryKey: ['scopeSellers'] });
        void queryClient.invalidateQueries({ queryKey: ['activeScope'] });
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
            setMarket,
            stores,
            sellers,
            isLoading: isAuthenticated && (scope ? activeScopeQuery.isPending : !scopeChoiceMade),
            refresh,
        }),
        [
            scope,
            active,
            coverage,
            setScope,
            setMarket,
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
