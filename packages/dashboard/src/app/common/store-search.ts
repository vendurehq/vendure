import { validateContentLanguageSearch } from '@/vdb/hooks/use-content-languages.js';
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
    /** The language of the page's translated fields: see `useContentLanguages`. */
    lang?: string;
}

export function validateStoreSearch(search: Record<string, unknown>): StoreSearch {
    const { store } = search;
    const language = validateContentLanguageSearch(search);
    // The router parses a numeric ID, as in `?store=2`, to a number
    if (typeof store === 'number' || (typeof store === 'string' && store)) {
        return { store: String(store), ...language };
    }
    return language;
}

/**
 * Validates the search of a list page whose Store picker sets its `store` search param, such as the
 * order list: the `store`, and the list's own params, such as its page and filters.
 */
export function validateStoreListSearch(
    search: Record<string, unknown>,
): StoreSearch & Record<string, unknown> {
    const { store, ...rest } = search;
    return { ...rest, ...validateStoreSearch({ store }) };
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

/**
 * The route options of a detail page that reads its record in the Store of its `store` search
 * param, such as a record created in another Store than the Dashboard's. Spread them into the
 * route, and give its `detailPageRouteLoader` the `localScope` `getLocationStoreScope`.
 */
export const storeSearchRouteOptions = {
    validateSearch: validateStoreSearch,
    loaderDeps: ({ search }: { search: StoreSearch }) => ({ store: search.store }),
};

/**
 * The search of a breadcrumb to another page of the same records, such as from a variant to its
 * product: `{ store }`, so the link stays in the Store of the page's location. Without a `store`
 * param there is none.
 */
export function getLocationStoreSearch(location: {
    search: Record<string, unknown>;
}): { store: string } | undefined {
    const { store } = validateStoreSearch(location.search);
    return store ? { store } : undefined;
}

/** The scope of the `store` search param of a location, as the `localScope` of a route loader. */
export function getLocationStoreScope(location: { search: Record<string, unknown> }) {
    return getStoreSearchScope(validateStoreSearch(location.search).store);
}

/**
 * Validates the search of a Markets or Sales Channels page, whose `store` search param is the Store
 * the page works in. Unlike a list of orders, such a page has no "All Stores" view: it lists and
 * creates the records of one Store, so `all` is dropped.
 */
export function validateSettingsPageSearch(
    search: Record<string, unknown>,
): StoreSearch & Record<string, unknown> {
    const { store, ...rest } = validateStoreListSearch(search);
    return { ...rest, store: store === ALL_STORES_SEARCH ? undefined : store };
}
