import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeSellersDocument, scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import { SCOPE_LIST_PAGE_SIZE, usePagedList } from '@/vdb/hooks/use-paged-list.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { labelMatches, storeSearchFilter } from '@/vdb/utils/store-listings.js';
import { useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { useCallback, useMemo } from 'react';

import { sellerScope, storeScope } from '../role-assignment/role-assignment-scopes.js';

/**
 * A Store or Seller in a scope list, with its label.
 */
export interface ScopeEntityItem {
    scope: RoleScope;
    label: string;
}

export interface UseScopeEntityPagesInput {
    /** The kind of entity to list. Nothing is listed without one. */
    kind: 'STORE' | 'SELLER' | undefined;
    /** Every Store or Seller (`'ALL'`, paged from the server), or only those with these ids. */
    ids: 'ALL' | string[];
    /** Filters the Stores by code (or the default Store by its label), or the Sellers by name. */
    search: string;
}

/**
 * A paged, searchable list of Stores or Sellers, for the scope pickers. When only some ids are
 * listed and the list cannot be read (reading Sellers needs ReadSeller), they are still listed,
 * named by id.
 */
export function useScopeEntityPages({ kind, ids, search }: UseScopeEntityPagesInput) {
    const { t } = useLingui();
    const debouncedSearch = useDebounce(search, 250);
    const storeCodeLabel = useStoreCodeLabel();
    const pageAll = ids === 'ALL';
    const enabled = !!kind && (pageAll || ids.length > 0);

    const fetchPage = useCallback(
        async (skip: number, term: string) => {
            const idFilter = pageAll ? {} : { id: { in: ids } };
            const options = { skip, take: SCOPE_LIST_PAGE_SIZE };
            if (kind === 'SELLER') {
                const { sellers } = await api.query(scopeSellersDocument, {
                    options: {
                        ...options,
                        sort: { name: 'ASC' },
                        filter: { ...idFilter, ...(term ? { name: { contains: term } } : {}) },
                    },
                });
                return {
                    totalItems: sellers.totalItems,
                    items: sellers.items.map(s => ({ scope: sellerScope(s.id), label: s.name })),
                };
            }
            const { stores } = await api.query(scopeStoreOptionsDocument, {
                options: {
                    ...options,
                    sort: { code: 'ASC' },
                    filter: {
                        ...idFilter,
                        ...storeSearchFilter(term, storeCodeLabel),
                    },
                },
            });
            return {
                totalItems: stores.totalItems,
                items: stores.items.map(s => ({
                    scope: storeScope(s.id),
                    label: storeCodeLabel(s.code),
                })),
            };
        },
        [kind, ids, pageAll, storeCodeLabel],
    );
    const query = usePagedList<ScopeEntityItem>(
        ['scopeOptions', kind, ids],
        fetchPage,
        enabled,
        debouncedSearch.trim(),
        // The key names the kind and the ids, so another kind's items are never shown
        { keepPreviousItems: false },
    );

    const items: ScopeEntityItem[] = useMemo(() => {
        if (!kind) {
            return [];
        }
        const fallback =
            query.error && !pageAll
                ? ids
                      .map(id => ({
                          scope: kind === 'STORE' ? storeScope(id) : sellerScope(id),
                          label: kind === 'STORE' ? t`Store ${id}` : t`Seller ${id}`,
                      }))
                      .filter(item => labelMatches(item.label, debouncedSearch))
                : [];
        return query.error && query.items.length === 0 ? fallback : query.items;
    }, [kind, query.items, query.error, pageAll, ids, debouncedSearch, t]);

    return {
        items,
        isLoading: query.isLoading,
        /** Every Store or Seller was to be listed, and the list could not be read. */
        loadFailed: !!query.error && pageAll,
        hasNextPage: query.hasNextPage,
        isFetchingNextPage: query.isFetchingNextPage,
        fetchNextPage: query.fetchNextPage,
    };
}
