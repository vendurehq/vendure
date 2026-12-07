import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api } from '@/vdb/graphql/api.js';
import {
    ScopeStoresResult,
    scopeSellersDocument,
    scopeStoresDocument,
} from '@/vdb/graphql/scope-operations.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { GrantRefusalReason } from '@/vdb/utils/role-grants.js';
import { useLingui } from '@lingui/react/macro';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useMemo } from 'react';

import { AssignmentScope, GLOBAL_SCOPE, sellerScope, storeScope } from '../utils/role-assignment-scopes.js';

export const SCOPE_OPTIONS_PAGE_SIZE = 25;

export type ScopeKind = AssignmentScope['kind'];

/**
 * A Store or Seller offered by the scope picker, with the reason it cannot be picked, if any.
 */
export interface ScopeOption {
    scope: AssignmentScope;
    label: string;
    refusal?: GrantRefusalReason;
}

/**
 * A kind of scope offered by the scope picker, with the reason it cannot be picked, if any.
 */
export interface ScopeKindOption {
    kind: ScopeKind;
    refusal?: GrantRefusalReason;
}

export interface UseScopeOptionsInput {
    /** The Role to grant. Nothing is offered without one. */
    roleId: string | undefined;
    /** The kind of scope whose Stores or Sellers to list. */
    kind: ScopeKind;
    /** Filters the Stores by code, or the Sellers by name. */
    search: string;
    /** The grant is for the User of an API key. */
    forApiKey?: boolean;
}

/**
 * The data of the scope picker: which kinds of scope the Role can be granted at, and a paged,
 * searchable list of the Stores or Sellers of the picked kind. When the active user's global
 * permissions cover the Role, every Store or Seller is paged through from the server. Otherwise
 * only the Stores or Sellers where the Role can be granted and the user's own ones are listed,
 * and those where it cannot be granted carry the reason.
 */
export function useScopeOptions({ roleId, kind, search, forApiKey }: UseScopeOptionsInput) {
    const { t } = useLingui();
    const { scopes } = useAuth();
    const { refusalAt, grantableIds } = useGrantableRoles({ forApiKey });
    const debouncedSearch = useDebounce(search, 250);

    const kinds: ScopeKindOption[] = useMemo(() => {
        if (!roleId) {
            return [];
        }
        const entityKindRefusal = (entityKind: 'STORE' | 'SELLER'): GrantRefusalReason | undefined => {
            const ids = grantableIds(roleId, entityKind);
            if (ids === 'ALL' || ids.length > 0) {
                return undefined;
            }
            // Say why for a Store or Seller of this kind, so the picker can name the reason
            const probe = entityKind === 'STORE' ? storeScope('') : sellerScope('');
            return refusalAt(roleId, probe) ?? 'MISSING_PERMISSIONS';
        };
        return [
            { kind: 'GLOBAL', refusal: refusalAt(roleId, GLOBAL_SCOPE) },
            { kind: 'STORE', refusal: entityKindRefusal('STORE') },
            { kind: 'SELLER', refusal: entityKindRefusal('SELLER') },
        ];
    }, [roleId, refusalAt, grantableIds]);

    const entityKind = kind === 'GLOBAL' ? undefined : kind;
    const grantable = useMemo(
        () => (roleId && entityKind ? grantableIds(roleId, entityKind) : []),
        [roleId, entityKind, grantableIds],
    );
    const pageAll = grantable === 'ALL';
    // Without global cover, the list is the Stores or Sellers where the Role can be granted
    // (for an owned Role, its owner), plus the active user's own ones, so that those where it
    // cannot be granted show the reason
    const listedIds = useMemo(() => {
        const own =
            entityKind === 'STORE'
                ? (scopes?.stores ?? []).map(s => s.storeId)
                : entityKind === 'SELLER'
                  ? (scopes?.sellers ?? []).map(s => s.sellerId)
                  : [];
        return Array.from(new Set([...(grantable === 'ALL' ? [] : grantable), ...own]));
    }, [entityKind, scopes, grantable]);
    const enabled = !!roleId && !!entityKind && (pageAll || listedIds.length > 0);

    const query = useInfiniteQuery({
        queryKey: ['scopeOptions', entityKind, pageAll ? 'all' : listedIds, debouncedSearch],
        queryFn: async ({ pageParam }) => {
            const term = debouncedSearch.trim();
            const idFilter = pageAll ? {} : { id: { in: listedIds } };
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
                    filter: { ...idFilter, ...(term ? { code: { contains: term } } : {}) },
                },
            })) as ScopeStoresResult;
            return {
                totalItems: myChannels.totalItems,
                items: myChannels.items.map(s => ({
                    scope: storeScope(s.id),
                    label: s.code === DEFAULT_CHANNEL_CODE ? t`Default channel` : s.code,
                })),
            };
        },
        initialPageParam: 0,
        getNextPageParam: (lastPage, allPages) => {
            const fetched = allPages.reduce((sum, page) => sum + page.items.length, 0);
            return fetched < lastPage.totalItems ? fetched : undefined;
        },
        enabled,
        // Reading Sellers needs ReadSeller; without it the own Sellers are named by id
        retry: false,
    });

    const options: ScopeOption[] = useMemo(() => {
        if (!roleId || !entityKind) {
            return [];
        }
        const fetched = query.data?.pages.flatMap(page => page.items);
        const items =
            fetched ??
            (query.isError && !pageAll
                ? listedIds.map(id => ({
                      scope: entityKind === 'STORE' ? storeScope(id) : sellerScope(id),
                      label: entityKind === 'STORE' ? t`Store ${id}` : t`Seller ${id}`,
                  }))
                : []);
        return items.map(item => ({ ...item, refusal: refusalAt(roleId, item.scope) }));
    }, [roleId, entityKind, query.data, query.isError, pageAll, listedIds, refusalAt, t]);

    return {
        kinds,
        options,
        isLoading: enabled && query.isLoading,
        hasNextPage: query.hasNextPage,
        isFetchingNextPage: query.isFetchingNextPage,
        fetchNextPage: () => void query.fetchNextPage(),
    };
}
