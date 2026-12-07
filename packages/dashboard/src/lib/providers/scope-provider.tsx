import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import {
    activeScopeDocument,
    scopeMarketFragment,
    scopeSellerFragment,
    scopeSellersDocument,
    scopeStoreFragment,
    scopeStoresDocument,
} from '@/vdb/graphql/scope.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import {
    chooseDefaultScope,
    DashboardScope,
    getSavedScopes,
    getScopeCoverage,
    getScopeKey,
    getScopeRefusal,
    getScopeTargetKey,
    pickLastScope,
    readStoredScope,
    ScopeCoverage,
    toDashboardScope,
    writeStoredScope,
} from '@/vdb/utils/scope.js';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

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

type ActiveScopeResult = ResultOf<typeof activeScopeDocument>['activeScope'];

/**
 * @description
 * A paged list of the Stores or Sellers the administrator can switch to, which loads one page at
 * a time and can be searched.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export interface ScopeListState<T> {
    /** The items of the pages loaded so far. */
    items: T[];
    totalItems: number;
    hasNextPage: boolean;
    fetchNextPage: () => void;
    isLoading: boolean;
    isFetchingNextPage: boolean;
    /** Filters the list by the Store code or Seller name. */
    searchTerm: string;
    setSearchTerm: (term: string) => void;
}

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
    /** The SalesChannel of the active scope: the Store's default SalesChannel. */
    salesChannel: ActiveScopeResult['salesChannel'] | undefined;
    /**
     * True when the server treats the request as global. While Channel exists, that is also the
     * case in the default Store.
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
    stores: ScopeListState<ScopeStore>;
    sellers: ScopeListState<ScopeSeller>;
    isLoading: boolean;
    /** Reloads the role assignments, the lists and the active scope, for example after a Store was created. */
    refresh: () => void;
}

export const ScopeContext = React.createContext<ScopeContextValue | undefined>(undefined);

/**
 * The query key of the useChannel adapter's list of every Store.
 */
export const CHANNEL_ADAPTER_STORES_QUERY_KEY = 'channelAdapterStores';

/**
 * The queries which a change of scope doesn't refetch: the lists sent with their own scope headers
 * or none, whose result doesn't depend on the scope, and the active scope, whose key holds the
 * scope and so is fetched anew.
 */
const QUERY_KEYS_KEPT_ON_SCOPE_CHANGE: readonly unknown[] = [
    'scopeStores',
    'scopeSellers',
    'activeScope',
    CHANNEL_ADAPTER_STORES_QUERY_KEY,
];

const PAGE_SIZE = 25;

type Page<T> = { items: T[]; totalItems: number };

function usePagedList<T>(
    queryKey: readonly unknown[],
    fetchPage: (skip: number, searchTerm: string) => Promise<Page<T>>,
    enabled: boolean,
): ScopeListState<T> {
    const [searchTerm, setSearchTerm] = React.useState('');
    const query = useInfiniteQuery({
        queryKey: [...queryKey, searchTerm],
        queryFn: ({ pageParam }) => fetchPage(pageParam, searchTerm),
        initialPageParam: 0,
        getNextPageParam: (lastPage, pages) => {
            const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
            return loaded < lastPage.totalItems && lastPage.items.length ? loaded : undefined;
        },
        enabled,
        retry: false,
    });
    const items = React.useMemo(() => query.data?.pages.flatMap(page => page.items) ?? [], [query.data]);
    const { fetchNextPage, hasNextPage, isPending, isFetchingNextPage } = query;
    const totalItems = query.data?.pages[0]?.totalItems ?? 0;
    const loadNextPage = React.useCallback(() => void fetchNextPage(), [fetchNextPage]);
    return React.useMemo(
        () => ({
            items,
            totalItems,
            hasNextPage,
            fetchNextPage: loadNextPage,
            isLoading: enabled && isPending,
            isFetchingNextPage,
            searchTerm,
            setSearchTerm,
        }),
        [items, totalItems, hasNextPage, loadNextPage, enabled, isPending, isFetchingNextPage, searchTerm],
    );
}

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

    const stores = usePagedList<ScopeStore>(
        ['scopeStores', isAuthenticated],
        (skip, searchTerm) =>
            api
                // The Stores the admin covers don't depend on the scope, and a refused scope
                // would fail the request
                .query(
                    scopeStoresDocument,
                    {
                        options: {
                            skip,
                            take: PAGE_SIZE,
                            sort: { id: 'ASC' },
                            filter: searchTerm ? { code: { contains: searchTerm } } : undefined,
                        },
                    },
                    WITHOUT_SCOPE_HEADERS,
                )
                .then(result => result.stores),
        isAuthenticated,
    );

    const sellerIds = coverage.sellerIds;
    const sellers = usePagedList<ScopeSeller>(
        ['scopeSellers', isAuthenticated, coverage.global, sellerIds.join(',')],
        async (skip, searchTerm) => {
            const nameFilter = searchTerm ? { name: { contains: searchTerm } } : undefined;
            if (coverage.global) {
                return api
                    .query(
                        scopeSellersDocument,
                        { options: { skip, take: PAGE_SIZE, sort: { id: 'ASC' }, filter: nameFilter } },
                        WITHOUT_SCOPE_HEADERS,
                    )
                    .then(result => result.sellers);
            }
            if (!sellerIds.length) {
                return { items: [], totalItems: 0 };
            }
            // Read in the scope of the first Seller, where a Seller admin's assignments apply.
            try {
                const result = await api.query(
                    scopeSellersDocument,
                    {
                        options: {
                            skip,
                            take: PAGE_SIZE,
                            sort: { id: 'ASC' },
                            filter: { id: { in: sellerIds }, ...nameFilter },
                        },
                    },
                    { [uiConfig.api.sellerHeaderKey]: sellerIds[0] },
                );
                return result.sellers;
            } catch {
                // Without ReadSeller the names can't be read, so the ids stand in for them.
                const items = sellerIds.map(id => ({ id, name: id }));
                return { items: items.slice(skip, skip + PAGE_SIZE), totalItems: items.length };
            }
        },
        isAuthenticated && (coverage.global || sellerIds.length > 0),
    );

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
                void queryClient.invalidateQueries({
                    predicate: query => !QUERY_KEYS_KEPT_ON_SCOPE_CHANGE.includes(query.queryKey[0]),
                });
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

    // Choose the scope once the role assignments, the saved settings and the first Stores are known
    React.useEffect(() => {
        if (!isAuthenticated || !scopeChoiceMade) {
            return;
        }
        const savedScope = pickLastScope(getSavedScopes(settings), coverage, refusedKeys);
        // A refused Market is dropped for this session, but stays saved
        const lastScope =
            savedScope && refusedMarketKeys.has(getScopeKey(savedScope))
                ? { ...savedScope, marketCode: undefined }
                : savedScope;
        const chosen = chooseDefaultScope({ lastScope, coverage, firstStoreId, firstSellerId });
        // Without a Store, for example when the Stores could not be loaded, a global admin is not
        // put in the global scope unless they chose it
        if (!chosen || (chosen.kind === 'GLOBAL' && lastScope?.kind !== 'GLOBAL')) {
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
            void queryClient.invalidateQueries({ queryKey: [CHANNEL_ADAPTER_STORES_QUERY_KEY] });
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
            salesChannel: active?.salesChannel ?? undefined,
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
