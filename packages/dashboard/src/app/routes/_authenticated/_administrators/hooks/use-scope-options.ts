import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api } from '@/vdb/graphql/api.js';
import {
    ScopeStoresResult,
    scopeSellersDocument,
    scopeStoresDocument,
} from '@/vdb/graphql/scope-operations.js';
import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { GrantRefusalReason, ScopeKindOption } from '@/vdb/utils/role-grants.js';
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
import { ScopeKind } from './use-add-role-assignment.js';

export const SCOPE_OPTIONS_PAGE_SIZE = 25;

/**
 * A Store or Seller offered by the scope picker, with the reason it cannot be picked, if any.
 */
export interface ScopeOption {
    scope: AssignmentScope;
    label: string;
    refusal?: GrantRefusalReason;
}

export interface UseScopeOptionsInput {
    /** The Role to grant. Nothing is offered without one. */
    roleId: string | undefined;
    /** The kind of scope whose Stores or Sellers to list. */
    kind: ScopeKind;
    /** Filters the Stores by code (or the default Store by its label), or the Sellers by name. */
    search: string;
    /** The grant is for the User of an API key. */
    forApiKey?: boolean;
}

/**
 * The data of the scope picker: which kinds of scope the Role can be granted at, and a paged,
 * searchable list of the Stores or Sellers of the picked kind (see `listedEntityIds`), each with
 * the reason it cannot be picked, if any.
 */
export function useScopeOptions({ roleId, kind, search, forApiKey }: UseScopeOptionsInput) {
    const { t } = useLingui();
    const { refusalAt, listedIds, scopeKindsFor } = useGrantableRoles({ forApiKey });
    const debouncedSearch = useDebounce(search, 250);
    const defaultStoreLabel = t`Default channel`;

    const kinds: ScopeKindOption[] = useMemo(
        () => (roleId ? scopeKindsFor(roleId) : []),
        [roleId, scopeKindsFor],
    );
    const entityKind = kind === 'GLOBAL' ? undefined : kind;
    const listed = useMemo(
        () => (roleId && entityKind ? listedIds(roleId, entityKind) : []),
        [roleId, entityKind, listedIds],
    );
    const pageAll = listed === 'ALL';
    const enabled = !!roleId && !!entityKind && (pageAll || listed.length > 0);

    const query = useInfiniteQuery({
        queryKey: ['scopeOptions', entityKind, listed, debouncedSearch],
        queryFn: async ({ pageParam }) => {
            const term = debouncedSearch.trim();
            const idFilter = pageAll ? {} : { id: { in: listed } };
            const options = { skip: pageParam, take: SCOPE_OPTIONS_PAGE_SIZE };
            if (entityKind === 'SELLER') {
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
            const { myChannels } = (await api.query(scopeStoresDocument, {
                options: {
                    ...options,
                    sort: { code: 'ASC' },
                    filter: {
                        ...idFilter,
                        ...storeSearchFilter(term, defaultStoreLabel, DEFAULT_CHANNEL_CODE),
                    },
                },
            })) as ScopeStoresResult;
            return {
                totalItems: myChannels.totalItems,
                items: myChannels.items.map(s => ({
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
        // Reading Sellers needs ReadSeller; without it the listed Sellers are named by id
        retry: false,
    });

    const options: ScopeOption[] = useMemo(() => {
        if (!roleId || !entityKind) {
            return [];
        }
        const fetched = query.data?.pages.flatMap(page => page.items);
        // When the list cannot be read, the listed ids are still offered, named by id
        const fallback =
            query.isError && !pageAll
                ? listed
                      .map(id => ({
                          scope: entityKind === 'STORE' ? storeScope(id) : sellerScope(id),
                          label: entityKind === 'STORE' ? t`Store ${id}` : t`Seller ${id}`,
                      }))
                      .filter(item => labelMatches(item.label, debouncedSearch))
                : [];
        return (fetched ?? fallback).map(item => ({ ...item, refusal: refusalAt(roleId, item.scope) }));
    }, [roleId, entityKind, query.data, query.isError, pageAll, listed, debouncedSearch, refusalAt, t]);

    return {
        kinds,
        options,
        isLoading: enabled && query.isLoading,
        /** Every Store or Seller was to be listed, and the list could not be read. */
        loadFailed: query.isError && pageAll,
        hasNextPage: query.hasNextPage,
        isFetchingNextPage: query.isFetchingNextPage,
        fetchNextPage: () => void query.fetchNextPage(),
    };
}
