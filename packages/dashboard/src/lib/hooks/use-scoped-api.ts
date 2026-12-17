import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import * as React from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

/**
 * The headers of a request in the page's scope. Headers which choose a scope themselves, with a
 * Store, Seller or Market header or `WITHOUT_SCOPE_HEADERS`, are sent alone. Other headers are sent
 * with the page's.
 */
function getScopedHeaders(scopeHeaders: Record<string, string>, requestHeaders: HeadersInit | undefined) {
    if (!requestHeaders) {
        return scopeHeaders;
    }
    const own = new Headers(requestHeaders);
    const { storeHeaderKey, sellerHeaderKey, marketCodeKey } = uiConfig.api;
    const scopeKeys = [storeHeaderKey, sellerHeaderKey, marketCodeKey, ...Object.keys(WITHOUT_SCOPE_HEADERS)];
    if (scopeKeys.some(key => own.has(key))) {
        return requestHeaders;
    }
    const headers = new Headers(scopeHeaders);
    own.forEach((value, key) => headers.set(key, value));
    return Object.fromEntries(headers.entries());
}

/** The api client, which sends each request in the scope of the given headers. */
function withScopeHeaders(scopeHeaders: Record<string, string>): typeof api {
    const query = ((document: any, variables?: any, requestHeaders?: HeadersInit) =>
        api.query(document, variables, getScopedHeaders(scopeHeaders, requestHeaders))) as typeof api.query;
    // Without variables, `mutate` returns the function which sends the mutation, as `api.mutate` does
    const mutate = ((document: any, variables?: any, requestHeaders?: HeadersInit) =>
        (api.mutate as any)(
            document,
            variables,
            getScopedHeaders(scopeHeaders, requestHeaders),
        )) as typeof api.mutate;
    const uploadWithProgress = ((document: any, variables: any, options: any = {}) =>
        api.uploadWithProgress(document, variables, {
            ...options,
            headers: getScopedHeaders(scopeHeaders, options.headers),
        })) as typeof api.uploadWithProgress;
    return { ...api, query, mutate, uploadWithProgress };
}

/**
 * @description
 * Returns the `api` client, which sends its requests in the page's scope inside a
 * {@link LocalScopeProvider}, and in the Dashboard's scope outside one, as `api` does.
 *
 * Use it in place of `api` in a component which can be on a page with a scope of its own, such as
 * an order's page, which works in the order's Store and Market. The query key of a query whose
 * result depends on the scope, such as a list of products with their prices, should also contain
 * the `queryKey` of {@link useLocalScope}.
 *
 * - `query`, `mutate` and `uploadWithProgress` send the page's Store, Seller and Market headers.
 * - Headers which a request gives itself are sent with the page's. When they choose a scope
 *   themselves, with a Store, Seller or Market header or `WITHOUT_SCOPE_HEADERS`, they are sent
 *   alone.
 * - When the role assignments don't cover the page's scope, or the server refuses its Store or
 *   Seller, the page works in the Dashboard's scope, and the hook returns the `api` client. A
 *   refused Market is left out.
 *
 * @example
 * ```tsx
 * const scopedApi = useScopedApi();
 *
 * const { mutate: addNote } = useMutation({
 *     mutationFn: scopedApi.mutate(addNoteToOrderDocument),
 * });
 * ```
 *
 * @docsCategory hooks
 * @docsPage useScopedApi
 * @docsWeight 0
 * @since 4.0.0
 */
export function useScopedApi(): typeof api {
    const scopeHeaders = useLocalScope()?.requestHeaders;
    return React.useMemo(() => (scopeHeaders ? withScopeHeaders(scopeHeaders) : api), [scopeHeaders]);
}
