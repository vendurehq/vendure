import { loadLocalScope } from '@/vdb/components/shared/local-scope-provider.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { DashboardScope, getScopeCoverage } from '@/vdb/utils/scope.js';

/** The search params of an order's pages. */
export interface OrderSearch {
    /** The Store to read the order in, when the Dashboard's scope can't see it, as from a list of that Store. */
    store?: string;
}

export function validateOrderSearch(search: Record<string, unknown>): OrderSearch {
    const { store } = search;
    // The router parses a numeric ID, as in `?store=2`, to a number
    if (typeof store === 'number' || (typeof store === 'string' && store)) {
        return { store: String(store) };
    }
    return {};
}

/**
 * The search params of a link to another page of the same order: the Store which the page works
 * in, so that the next page reads the order there too.
 */
export function useOrderSearch(): { store: string } | undefined {
    const storeId = useLocalScope()?.scope.storeId;
    return storeId ? { store: storeId } : undefined;
}

/** The scope an order's page reads the order in: the Store of the `store` search param. */
export function getOrderReadScope(store: string | undefined): DashboardScope | undefined {
    return store ? { kind: 'STORE', storeId: store } : undefined;
}

/**
 * The scope an order's page works in: the order's Store and Market. The variants a draft can add,
 * their prices, the currency of amounts entered, and the permissions the page checks are those of
 * the order's Store. An order without a Store, from before 4.0, keeps the scope it was read in.
 */
export function getOrderScope(
    order: { storeId?: string | null; market?: { code: string } | null },
    store: string | undefined,
): DashboardScope | undefined {
    if (!order.storeId) {
        return getOrderReadScope(store);
    }
    return { kind: 'STORE', storeId: order.storeId, marketCode: order.market?.code ?? undefined };
}

/** {@link loadLocalScope} for an order's route loader. */
export function loadOrderScope(context: any, scope: DashboardScope | undefined) {
    return loadLocalScope(
        context.queryClient,
        scope,
        getScopeCoverage(context.auth?.scopes),
        !!context.auth?.isAuthenticated,
    );
}

/** The `store` search param of the order list in the global scope, for "All Stores". */
export const ALL_STORES_SEARCH = 'all';

/**
 * The search params of the order list: its `store`, and the list's own params, such as its page
 * and filters.
 */
export function validateOrderListSearch(
    search: Record<string, unknown>,
): OrderSearch & Record<string, unknown> {
    const { store, ...rest } = search;
    return { ...rest, ...validateOrderSearch({ store }) };
}

/**
 * The scope the order list works in: the Store of its `store` search param, the global scope for
 * `all`, or the Dashboard's scope without one.
 */
export function getOrderListScope(store: string | undefined): DashboardScope | undefined {
    if (!store) {
        return undefined;
    }
    return store === ALL_STORES_SEARCH ? { kind: 'GLOBAL' } : { kind: 'STORE', storeId: store };
}

/** The `store` search param of the order list in a scope. A Seller scope has none. */
export function getOrderListStore(scope: DashboardScope): string | undefined {
    if (scope.kind === 'GLOBAL') {
        return ALL_STORES_SEARCH;
    }
    return scope.kind === 'STORE' ? scope.storeId : undefined;
}
