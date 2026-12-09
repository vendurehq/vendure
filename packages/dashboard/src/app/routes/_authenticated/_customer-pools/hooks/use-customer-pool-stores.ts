import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { customerPoolStoresDocument } from '../customer-pools.graphql.js';
import { fetchAllPages } from '../utils/fetch-all-pages.js';

const PAGE_SIZE = 100;
/** The most Stores read to find those on a CustomerPool. */
export const MAX_STORES = 1000;

/**
 * The Stores which use a CustomerPool.
 */
export function useCustomerPoolStores(poolId: string) {
    return useQuery({
        queryKey: ['customerPoolStores', poolId],
        queryFn: async () => {
            // TODO(v4-channels P10-2): the stores query has no pool filter, so the Stores are read and filtered here.
            const { items, complete } = await fetchAllPages(
                async (skip, take) => {
                    const result = await api.query(customerPoolStoresDocument, {
                        options: { skip, take, sort: { code: 'ASC' } },
                    });
                    return result.stores;
                },
                PAGE_SIZE,
                MAX_STORES,
            );
            return { stores: items.filter(store => store.pool.id === poolId), complete };
        },
        placeholderData: undefined,
    });
}
