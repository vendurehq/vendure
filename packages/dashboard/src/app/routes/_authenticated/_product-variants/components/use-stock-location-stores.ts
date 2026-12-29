import { api } from '@/vdb/graphql/api.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import { useQueries } from '@tanstack/react-query';
import { uiConfig } from 'virtual:vendure-ui-config';

import { stockLocationsQueryDocument } from '../product-variants.graphql.js';
import type { StockStore } from '../utils/store-stock.js';

/**
 * Which Stores sell from each stock location. A stock location does not name its Stores, so this
 * reads the locations of every Store: call it `enabled` only for a few Stores.
 *
 * Without an answer, because it is off or the role cannot read the locations of a Store,
 * `getStores()` returns every Store.
 */
export function useStockLocationStores(stores: StockStore[], enabled: boolean) {
    const queries = useQueries({
        queries: stores.map(store => ({
            queryKey: ['stockLocations', 'store', store.id],
            queryFn: async () => {
                const headers = getScopeHeaders({ kind: 'STORE', storeId: store.id }, uiConfig.api);
                const { stockLocations } = await api.query(stockLocationsQueryDocument, {}, headers);
                return stockLocations.items.map(location => location.id);
            },
            enabled,
            retry: false,
        })),
    });
    const known = enabled && queries.every(query => query.data);
    return {
        isLoading: enabled && queries.some(query => query.isLoading),
        getStores: (stockLocationId: string) =>
            known ? stores.filter((_, index) => queries[index].data?.includes(stockLocationId)) : stores,
    };
}
