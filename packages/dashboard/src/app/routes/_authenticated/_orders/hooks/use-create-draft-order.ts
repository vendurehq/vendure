import { getLocalScopeRequest } from '@/vdb/components/shared/local-scope-provider.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';

import { createDraftOrderDocument } from '../orders.graphql.js';

/**
 * Creates a draft order from the order list and opens it in its Store. A draft order is in one
 * Store. In a Store scope, it is created in that Store. In the global scope with several Stores,
 * `isPickingStore` asks for one, and `createInStore` creates it there. With one Store, the server
 * creates it in that Store.
 */
export function useCreateDraftOrder() {
    const { scope, stores, coverage } = useScope();
    const scopedApi = useScopedApi();
    const navigate = useNavigate();
    const { t } = useLingui();
    const [isPickingStore, setPickingStore] = useState(false);

    const mutation = useMutation({
        mutationFn: (storeId: string | undefined) =>
            scopedApi.mutate(
                createDraftOrderDocument,
                {},
                storeId
                    ? getLocalScopeRequest({ kind: 'STORE', storeId }, coverage)?.requestHeaders
                    : undefined,
            ),
        onSuccess: ({ createDraftOrder }) => {
            setPickingStore(false);
            void navigate({
                to: '/orders/draft/$id',
                params: { id: createDraftOrder.id },
                search: createDraftOrder.storeId ? { store: createDraftOrder.storeId } : undefined,
            });
        },
        onError: error => toast.error(t`Failed to create draft order`, { description: error.message }),
    });

    const create = () => {
        if (scope?.kind === 'GLOBAL' && stores.totalItems !== 1) {
            setPickingStore(true);
            return;
        }
        mutation.mutate(undefined);
    };

    return {
        create,
        createInStore: (storeId: string) => mutation.mutate(storeId),
        isPickingStore,
        setPickingStore,
        isPending: mutation.isPending,
    };
}
