import { api } from '@/vdb/graphql/api.js';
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
    getScopeCoverage,
    getScopeKey,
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
 * The scope saved by an earlier Dashboard: in localStorage, in the user settings, or as the
 * active Channel of a Dashboard before 4.0.0, whose id is its Store's id.
 */
function getLastScope(settings: { activeScope?: unknown; activeChannelId?: unknown }) {
    const legacyChannelId =
        typeof settings.activeChannelId === 'string' && settings.activeChannelId
            ? settings.activeChannelId
            : undefined;
    return (
        readStoredScope() ??
        toDashboardScope(settings.activeScope) ??
        (legacyChannelId ? ({ kind: 'STORE', storeId: legacyChannelId } as const) : undefined)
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
                .query(scopeStoresDocument, {
                    options: {
                        skip,
                        take: PAGE_SIZE,
                        sort: { id: 'ASC' },
                        filter: searchTerm ? { code: { contains: searchTerm } } : undefined,
                    },
                })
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
                    .query(scopeSellersDocument, {
                        options: { skip, take: PAGE_SIZE, sort: { id: 'ASC' }, filter: nameFilter },
                    })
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

    const applyScope = React.useCallback(
        (next: DashboardScope | undefined) => {
            const previousKey = getScopeKey(readStoredScope());
            writeStoredScope(next);
            setScopeState(next);
            if (next) {
                setActiveScope(next);
            }
            // Only refetch when the headers change: setting the same scope again would make
            // every visible query flash through a fetching state for nothing.
            if (previousKey !== getScopeKey(next)) {
                void queryClient.invalidateQueries();
            }
        },
        [queryClient, setActiveScope],
    );

    // Choose the scope once the role assignments, the saved settings and the first Stores are known
    const firstStoreId = stores.items[0]?.id ?? coverage.storeIds[0];
    const firstSellerId = sellerIds[0] ?? sellers.items[0]?.id;
    const scopeChoiceMade = !!scopes && settingsReady && !stores.isLoading;
    React.useEffect(() => {
        if (!isAuthenticated || !scopeChoiceMade) {
            return;
        }
        const chosen = chooseDefaultScope({
            lastScope: getLastScope(settings),
            coverage,
            firstStoreId,
            firstSellerId,
        });
        if (getScopeKey(chosen) !== getScopeKey(readStoredScope())) {
            applyScope(chosen);
            return;
        }
        if (getScopeKey(chosen) !== scopeKey) {
            setScopeState(chosen);
        }
        // The login writes the scope to localStorage only, so it is saved here
        if (chosen && getScopeKey(chosen) !== getScopeKey(toDashboardScope(settings.activeScope))) {
            setActiveScope(chosen);
        }
    }, [
        isAuthenticated,
        scopeChoiceMade,
        settings,
        coverage,
        firstStoreId,
        firstSellerId,
        scopeKey,
        applyScope,
        setActiveScope,
    ]);

    // A saved scope the server refuses, such as a deleted Store, falls back to the first Store
    React.useEffect(() => {
        if (!activeScopeQuery.isError) {
            return;
        }
        const fallback = chooseDefaultScope({ lastScope: undefined, coverage, firstStoreId, firstSellerId });
        if (getScopeKey(fallback) !== scopeKey) {
            applyScope(fallback);
        }
    }, [activeScopeQuery.isError, coverage, firstStoreId, firstSellerId, scopeKey, applyScope]);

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
