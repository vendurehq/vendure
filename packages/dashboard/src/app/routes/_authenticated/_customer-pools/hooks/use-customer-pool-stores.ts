import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';

import { customerPoolStoresDocument } from '../customer-pools.graphql.js';

/** The most Stores of a CustomerPool listed on its page. */
export const POOL_STORES_PAGE_SIZE = 50;

/**
 * The first Stores which use a CustomerPool, by code, with the number of them all.
 */
export function useCustomerPoolStores(poolId: string) {
    const scopedApi = useScopedApi();
    const scopeKey = useLocalScope()?.queryKey;
    return useQuery({
        queryKey: ['customerPoolStores', poolId, scopeKey],
        queryFn: async () => {
            const result = await scopedApi.query(customerPoolStoresDocument, {
                poolId,
                options: { take: POOL_STORES_PAGE_SIZE, sort: { code: 'ASC' } },
            });
            return result.stores;
        },
        placeholderData: undefined,
    });
}
