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

/** The scope a page reads its record in: the Store of the `store` search param. */
export function getStoreSearchScope(store: string | undefined): DashboardScope | undefined {
    return store ? { kind: 'STORE', storeId: store } : undefined;
}
