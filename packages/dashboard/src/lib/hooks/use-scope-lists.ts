import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { scopeSellersDocument, scopeStoresDocument } from '@/vdb/graphql/scope.graphql.js';
import { PagedListState, SCOPE_LIST_PAGE_SIZE, usePagedList } from '@/vdb/hooks/use-paged-list.js';
import { useStoreListHeaders } from '@/vdb/hooks/use-store-list-headers.js';
import type { ScopeSeller, ScopeStore } from '@/vdb/providers/scope-provider.js';
import type { ScopeCoverage } from '@/vdb/utils/scope.js';
import { useCallback } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

/**
 * @description
 * The Stores the administrator covers, one page at a time, filtered by code. The default Store
 * has no code to show, so it also matches when `defaultStoreLabel` (its label, such as
 * "Default store") contains the search term.
 *
 * The list doesn't depend on the active scope. A global admin reads it without scope headers, as a
 * refused scope would fail it. Any other admin reads it in the first Store they cover.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export function useScopeStoreList(
    enabled: boolean,
    searchTerm = '',
    defaultStoreLabel?: string,
): PagedListState<ScopeStore> {
    const storeHeaders = useStoreListHeaders();
    const fetchPage = useCallback(
        async (skip: number, term: string) => {
            const matchesDefault = !!term && !!defaultStoreLabel?.toLowerCase().includes(term.toLowerCase());
            const filter = term
                ? matchesDefault
                    ? { _or: [{ code: { contains: term } }, { code: { eq: V3_DEFAULT_CHANNEL_CODE } }] }
                    : { code: { contains: term } }
                : undefined;
            const result = await api.query(
                scopeStoresDocument,
                { options: { skip, take: SCOPE_LIST_PAGE_SIZE, sort: { id: 'ASC' }, filter } },
                storeHeaders,
            );
            return result.stores;
        },
        [defaultStoreLabel, storeHeaders],
    );
    return usePagedList<ScopeStore>(['scopeStores', enabled, storeHeaders], fetchPage, enabled, searchTerm);
}

/**
 * @description
 * The Sellers the administrator covers, one page at a time, filtered by name. A global admin
 * reads every Seller. A Seller admin reads their Sellers in the scope of the first one, where
 * their assignments apply, and gets the ids as names without the ReadSeller permission.
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @since 4.0.0
 */
export function useScopeSellerList(
    enabled: boolean,
    coverage: ScopeCoverage,
    searchTerm = '',
): PagedListState<ScopeSeller> {
    const { global, sellerIds } = coverage;
    const fetchPage = useCallback(
        async (skip: number, term: string) => {
            const nameFilter = term ? { name: { contains: term } } : undefined;
            const options = { skip, take: SCOPE_LIST_PAGE_SIZE, sort: { id: 'ASC' as const } };
            if (global) {
                const result = await api.query(
                    scopeSellersDocument,
                    { options: { ...options, filter: nameFilter } },
                    WITHOUT_SCOPE_HEADERS,
                );
                return result.sellers;
            }
            try {
                const result = await api.query(
                    scopeSellersDocument,
                    { options: { ...options, filter: { id: { in: sellerIds }, ...nameFilter } } },
                    { [uiConfig.api.sellerHeaderKey]: sellerIds[0] },
                );
                return result.sellers;
            } catch {
                const items = sellerIds
                    .filter(id => !term || id.includes(term))
                    .map(id => ({ id, name: id }));
                return {
                    items: items.slice(skip, skip + SCOPE_LIST_PAGE_SIZE),
                    totalItems: items.length,
                };
            }
        },
        [global, sellerIds],
    );
    return usePagedList<ScopeSeller>(
        ['scopeSellers', enabled, global, sellerIds.join(',')],
        fetchPage,
        enabled && (global || sellerIds.length > 0),
        searchTerm,
    );
}
