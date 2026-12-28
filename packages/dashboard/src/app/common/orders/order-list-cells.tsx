import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { orderSalesChannelDocument } from '../../routes/_authenticated/_orders/orders.graphql.js';

/** The Store of an order in the order list, by its code. */
export function OrderStoreLabel({ storeId }: Readonly<{ storeId: string }>) {
    const scopes = useMemo(() => [{ kind: 'STORE' as const, storeId }], [storeId]);
    const { labelFor } = useScopeLabels(scopes);
    return <>{labelFor(scopes[0])}</>;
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
