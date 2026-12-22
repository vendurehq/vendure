import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeSellersDocument, scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { readPageStore } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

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
 * code, or the Seller's name. A Store which {@link useScope} has loaded, such as the Store of the
 * page, has its name at once, also while the page loads again. The other Stores and the Sellers
 * passed in are looked up, so a list of a few scopes stays cheap however many Stores exist. A Store
 * or Seller the active user cannot read is named by its id.
 *
 * @docsCategory hooks
 * @docsPage useScopeLabels
 * @since 4.0.0
 */
export function useScopeLabels(scopes: readonly RoleScope[]) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const { store: scopeStore, stores: scopeStores } = useScope();
    const loadedStores = useMemo(
        () => (scopeStore ? [scopeStore, ...scopeStores.items] : scopeStores.items),
        [scopeStore, scopeStores.items],
    );
    // Names the Store of the page after a reload, until the Store is loaded
    const [lastPageStore] = useState(readPageStore);
    const storeIds = useMemo(() => {
        const ids = distinctIds(scopes.map(s => (s.kind === 'STORE' ? s.storeId : null)));
        return ids.filter(id => !loadedStores.some(store => store.id === id));
    }, [scopes, loadedStores]);
    const sellerIds = useMemo(
        () => distinctIds(scopes.map(s => (s.kind === 'SELLER' ? s.sellerId : null))),
        [scopes],
    );

    const { data: stores } = useQuery({
        queryKey: ['scopeLabels', 'stores', storeIds],
        queryFn: () =>
            lookUp(storeIds, async chunk => {
                const result = await api.query(scopeStoreOptionsDocument, {
                    options: { take: chunk.length, filter: { id: { in: chunk } } },
                });
                return result.stores.items;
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
            const knownStores = [
                ...loadedStores,
                ...(stores ?? []),
                ...(lastPageStore ? [lastPageStore] : []),
            ];
            const store = knownStores.find(s => s.id === scope.storeId);
            if (!store) {
                return t`Store ${scope.storeId}`;
            }
            return storeCodeLabel(store.code);
        },
        [loadedStores, stores, lastPageStore, sellers, storeCodeLabel, t],
    );

    return { labelFor };
}

function distinctIds(ids: Array<string | null | undefined>): string[] {
    return Array.from(new Set(ids.filter((id): id is string => !!id))).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }),
    );
}
