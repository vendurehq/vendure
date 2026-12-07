import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api } from '@/vdb/graphql/api.js';
import {
    ScopeStoresResult,
    scopeSellersDocument,
    scopeStoresDocument,
} from '@/vdb/graphql/scope-operations.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

/**
 * The ids sent in one lookup, well under the server's list limit.
 */
const LOOKUP_CHUNK_SIZE = 100;

async function lookUp<T>(ids: string[], fetchChunk: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK_SIZE) {
        chunks.push(ids.slice(i, i + LOOKUP_CHUNK_SIZE));
    }
    const results = await Promise.all(chunks.map(fetchChunk));
    return results.flat();
}

/**
 * @description
 * Names the scopes of role assignments and owners: "All Stores" for a global scope, the Store's
 * code, or the Seller's name. Only the Stores and Sellers passed in are looked up, so a list of
 * a few scopes stays cheap however many Stores exist. A Store or Seller the active user cannot
 * read is named by its id.
 *
 * @docsCategory hooks
 * @docsPage useScopeLabels
 * @since 4.0.0
 */
export function useScopeLabels(scopes: readonly RoleScope[]) {
    const { t } = useLingui();
    const storeIds = useMemo(
        () => distinctIds(scopes.map(s => (s.kind === 'STORE' ? s.storeId : null))),
        [scopes],
    );
    const sellerIds = useMemo(
        () => distinctIds(scopes.map(s => (s.kind === 'SELLER' ? s.sellerId : null))),
        [scopes],
    );

    const { data: stores } = useQuery({
        queryKey: ['scopeLabels', 'stores', storeIds],
        queryFn: () =>
            lookUp(storeIds, async chunk => {
                const result = (await api.query(scopeStoresDocument, {
                    options: { take: chunk.length, filter: { id: { in: chunk } } },
                })) as ScopeStoresResult;
                return result.myChannels.items;
            }),
        enabled: storeIds.length > 0,
        staleTime: 60_000,
    });
    const { data: sellers } = useQuery({
        queryKey: ['scopeLabels', 'sellers', sellerIds],
        queryFn: () =>
            lookUp(sellerIds, async chunk => {
                const result = await api.query(scopeSellersDocument, {
                    options: { take: chunk.length, filter: { id: { in: chunk } } },
                });
                return result.sellers.items;
            }),
        enabled: sellerIds.length > 0,
        staleTime: 60_000,
        // Reading Sellers needs ReadSeller; without it the Sellers are named by id
        retry: false,
    });

    const labelFor = useCallback(
        (scope: RoleScope): string => {
            if (scope.kind === 'GLOBAL') {
                return t`All Stores`;
            }
            if (scope.kind === 'SELLER') {
                const seller = sellers?.find(s => s.id === scope.sellerId);
                return seller?.name ?? t`Seller ${scope.sellerId}`;
            }
            const store = stores?.find(s => s.id === scope.storeId);
            if (!store) {
                return t`Store ${scope.storeId}`;
            }
            return store.code === DEFAULT_CHANNEL_CODE ? t`Default channel` : store.code;
        },
        [stores, sellers, t],
    );

    return { labelFor };
}

function distinctIds(ids: Array<string | null | undefined>): string[] {
    return Array.from(new Set(ids.filter((id): id is string => !!id))).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }),
    );
}
