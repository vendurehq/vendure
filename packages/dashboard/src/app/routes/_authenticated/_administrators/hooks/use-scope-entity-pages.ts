import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeSellersDocument, scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useLingui } from '@lingui/react/macro';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useMemo } from 'react';

import {
    AssignmentScope,
    labelMatches,
    sellerScope,
    storeScope,
    storeSearchFilter,
} from '../utils/role-assignment-scopes.js';

export const SCOPE_OPTIONS_PAGE_SIZE = 25;

/**
 * A Store or Seller in a scope list, with its label.
 */
export interface ScopeEntityItem {
    scope: AssignmentScope;
    label: string;
}

export interface UseScopeEntityPagesInput {
    /** The kind of entity to list. Nothing is listed without one. */
    kind: 'STORE' | 'SELLER' | undefined;
    /** Every Store or Seller (`'ALL'`, paged from the server), or only those with these ids. */
    ids: 'ALL' | string[];
    /** Filters the Stores by code (or the default Store by its label), or the Sellers by name. */
    search: string;
    /** Leaves out the default Store, which a request treats as global while Channel exists. */
    excludeDefaultStore?: boolean;
}

/**
 * A paged, searchable list of Stores or Sellers, for the scope pickers. When only some ids are
 * listed and the list cannot be read (reading Sellers needs ReadSeller), they are still listed,
 * named by id.
 */
export function useScopeEntityPages({ kind, ids, search, excludeDefaultStore }: UseScopeEntityPagesInput) {
    const { t } = useLingui();
    const debouncedSearch = useDebounce(search, 250);
    const defaultStoreLabel = t`Default channel`;
    const pageAll = ids === 'ALL';
    const enabled = !!kind && (pageAll || ids.length > 0);

    const query = useInfiniteQuery({
        queryKey: ['scopeOptions', kind, ids, debouncedSearch, !!excludeDefaultStore],
        queryFn: async ({ pageParam }) => {
            const term = debouncedSearch.trim();
            const idFilter = pageAll ? {} : { id: { in: ids } };
            const options = { skip: pageParam, take: SCOPE_OPTIONS_PAGE_SIZE };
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
                        ...storeSearchFilter(term, defaultStoreLabel, DEFAULT_CHANNEL_CODE, {
                            excludeDefaultStore,
                        }),
                    },
                },
            });
            return {
                totalItems: stores.totalItems,
                items: stores.items.map(s => ({
                    scope: storeScope(s.id),
                    label: s.code === DEFAULT_CHANNEL_CODE ? defaultStoreLabel : s.code,
                })),
            };
        },
        initialPageParam: 0,
        getNextPageParam: (lastPage, allPages) => {
            const fetched = allPages.reduce((sum, page) => sum + page.items.length, 0);
            return fetched < lastPage.totalItems ? fetched : undefined;
        },
        enabled,
        retry: false,
    });

    const items: ScopeEntityItem[] = useMemo(() => {
        if (!kind) {
            return [];
        }
        const fetched = query.data?.pages.flatMap(page => page.items);
        const fallback =
            query.isError && !pageAll
                ? ids
                      .map(id => ({
                          scope: kind === 'STORE' ? storeScope(id) : sellerScope(id),
                          label: kind === 'STORE' ? t`Store ${id}` : t`Seller ${id}`,
                      }))
                      .filter(item => labelMatches(item.label, debouncedSearch))
                : [];
        return fetched ?? fallback;
    }, [kind, query.data, query.isError, pageAll, ids, debouncedSearch, t]);

    return {
        items,
        isLoading: enabled && query.isLoading,
        /** Every Store or Seller was to be listed, and the list could not be read. */
        loadFailed: query.isError && pageAll,
        hasNextPage: query.hasNextPage,
        isFetchingNextPage: query.isFetchingNextPage,
        fetchNextPage: () => void query.fetchNextPage(),
    };
}
