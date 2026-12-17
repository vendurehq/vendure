import { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * The search params of a page which reads its record, such as an order or a customer, in the
 * Store of a link.
 */
export interface StoreSearch {
    /**
     * The Store to read the record in, when the Dashboard's scope can't see it, as from a list or
     * an order of that Store.
     */
    store?: string;
}

export function validateStoreSearch(search: Record<string, unknown>): StoreSearch {
    const { store } = search;
    // The router parses a numeric ID, as in `?store=2`, to a number
    if (typeof store === 'number' || (typeof store === 'string' && store)) {
        return { store: String(store) };
    }
    return {};
}

/** The `store` search param of the global scope, for "All Stores". */
export const ALL_STORES_SEARCH = 'all';

/**
 * The scope a page reads its record in: the Store of the `store` search param, or the global
 * scope for `all`. Without one, the page uses the Dashboard's scope.
 */
export function getStoreSearchScope(store: string | undefined): DashboardScope | undefined {
    if (!store) {
        return undefined;
    }
    return store === ALL_STORES_SEARCH ? { kind: 'GLOBAL' } : { kind: 'STORE', storeId: store };
}

/** The `store` search param of a scope. A Seller scope has none. */
export function getStoreSearch(scope: DashboardScope): string | undefined {
    if (scope.kind === 'GLOBAL') {
        return ALL_STORES_SEARCH;
    }
    return scope.kind === 'STORE' ? scope.storeId : undefined;
}
