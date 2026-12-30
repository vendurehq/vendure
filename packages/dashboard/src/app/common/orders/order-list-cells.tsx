import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';

import { orderSalesChannelDocument } from '../../routes/_authenticated/_orders/orders.graphql.js';
import { type RowStoreCellProps, useRowStoreLabels } from '../store-filter/use-row-store-labels.js';

type OrderStoreRow = {
    storeId?: string | null;
    // A Seller's administrator can't look up the Stores, so a list can select the Store itself
    store?: { code: string } | null;
    market?: { code: string } | null;
};

const getOrderStoreIds = ({ storeId, store }: OrderStoreRow) => (storeId && !store ? [storeId] : []);

/**
 * The Store of an order in the order list, by its code, and the Market in which the buyer ordered.
 * A Store with one Market often gives it its own code, and the Market can have its own column. It is
 * not repeated then.
 */
export function OrderStoreCell({ row, table }: Readonly<RowStoreCellProps<OrderStoreRow>>) {
    const labelFor = useRowStoreLabels(table, getOrderStoreIds);
    const { storeId, market } = row.original;
    if (!storeId) {
        return null;
    }
    const store = row.original.store?.code ?? labelFor(storeId);
    const showsMarket = !!market && market.code !== store && !table.getColumn('market')?.getIsVisible();
    return (
        <div className="flex min-w-0 flex-col">
            <span className="truncate">{store}</span>
            {showsMarket && <span className="truncate text-xs text-muted-foreground">{market.code}</span>}
        </div>
    );
}

/**
 * The SalesChannel of an order in the order list, by its code. Reading it needs the ReadSettings
 * or ReadSalesChannel permission.
 */
export function OrderSalesChannelLabel({ salesChannelId }: Readonly<{ salesChannelId: string }>) {
    const scopedApi = useScopedApi();
    const scopeKey = useLocalScope()?.queryKey;
    const { data, isPending } = useQuery({
        queryKey: ['orderSalesChannel', salesChannelId, scopeKey],
        queryFn: () => scopedApi.query(orderSalesChannelDocument, { id: salesChannelId }),
        staleTime: 60_000,
        retry: false,
    });
    if (isPending) {
        return null;
    }
    return <>{data?.salesChannel?.code ?? salesChannelId}</>;
}
