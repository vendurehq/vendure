import { api } from '@/vdb/graphql/api.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import * as React from 'react';

/** The api client, which sends each request with the given headers unless the request gives its own. */
function withRequestHeaders(headers: Record<string, string>): typeof api {
    const query = ((document: any, variables?: any, requestHeaders?: HeadersInit) =>
        api.query(document, variables, requestHeaders ?? headers)) as typeof api.query;
    // Without variables, `mutate` returns the function which sends the mutation, as `api.mutate` does
    const mutate = ((document: any, variables?: any, requestHeaders?: HeadersInit) =>
        (api.mutate as any)(document, variables, requestHeaders ?? headers)) as typeof api.mutate;
    return { ...api, query, mutate };
}

/**
 * @description
 * Returns the `api` client, which sends its requests in the page's scope inside a
 * {@link LocalScopeProvider}, and in the Dashboard's scope outside one, as `api` does. A request
 * which gives its own request headers is sent with those.
 *
 * Use it in place of `api` in a component which can be on a page with a scope of its own, such as
 * an order's page, which works in the order's Store and Market. The query key of a query whose
 * result depends on the scope, such as a list of products with their prices, should also contain
 * the `queryKey` of {@link useLocalScope}.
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
    const requestHeaders = useLocalScope()?.requestHeaders;
    return React.useMemo(() => (requestHeaders ? withRequestHeaders(requestHeaders) : api), [requestHeaders]);
}
