import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { customerPoolStoresDocument } from '../customer-pools.graphql.js';

/** The most Stores of a CustomerPool listed on its page. */
export const POOL_STORES_PAGE_SIZE = 50;

/**
 * The first Stores which use a CustomerPool, by code, with the number of them all.
 */
export function useCustomerPoolStores(poolId: string) {
    return useQuery({
        queryKey: ['customerPoolStores', poolId],
        queryFn: async () => {
            const result = await api.query(customerPoolStoresDocument, {
                poolId,
                options: { take: POOL_STORES_PAGE_SIZE, sort: { code: 'ASC' } },
            });
            return result.stores;
        },
        placeholderData: undefined,
    });
}
