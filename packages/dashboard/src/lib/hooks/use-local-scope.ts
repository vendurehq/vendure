import {
    LocalScopeContext,
    type LocalScopeContextValue,
} from '@/vdb/components/shared/local-scope-provider.js';
import * as React from 'react';

/**
 * @description
 * Returns the scope of the page, which a {@link LocalScopeProvider} sets, or undefined outside
 * one, where the page works in the Dashboard's scope. Pass its `requestHeaders` to a request the
 * page sends itself, and add its `queryKey` to the query's key.
 *
 * @example
 * ```tsx
 * const localScope = useLocalScope();
 *
 * const { data } = useQuery({
 *     queryKey: ['stockLevels', variantId, localScope?.queryKey],
 *     queryFn: () => api.query(stockLevelsDocument, { variantId }, localScope?.requestHeaders),
 * });
 * ```
 *
 * @docsCategory hooks
 * @docsPage useLocalScope
 * @docsWeight 0
 * @since 4.0.0
 */
export function useLocalScope(): LocalScopeContextValue | undefined {
    return React.useContext(LocalScopeContext);
}
