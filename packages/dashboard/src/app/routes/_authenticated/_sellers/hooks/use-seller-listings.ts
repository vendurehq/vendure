import { api } from '@/vdb/graphql/api.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useSetListingStatus } from '@/vdb/hooks/use-set-listing-status.js';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { listingsListDocument } from '../../_listings/listings.graphql.js';

const PAGE_SIZE = 10;

export function useSellerListings(sellerId: string) {
    const { hasPermissions } = usePermissions();
    const canReadListings = hasPermissions(['ReadProduct', 'ReadCatalog']);
    const [page, setPage] = useState(1);

    useEffect(() => {
        setPage(1);
    }, [sellerId]);

    const queryKey = useMemo(() => ['sellerListings', sellerId, page] as const, [sellerId, page]);
    const invalidateKeys = useMemo(() => [['sellerListings', sellerId]] as const, [sellerId]);

    const { data, isLoading, error } = useQuery({
        queryKey,
        queryFn: () =>
            api.query(listingsListDocument, {
                options: {
                    take: PAGE_SIZE,
                    skip: (page - 1) * PAGE_SIZE,
                    filter: { sellerId: { eq: sellerId } },
                    sort: { updatedAt: 'DESC' },
                },
            }),
        enabled: canReadListings && !!sellerId,
        placeholderData: undefined,
    });

    const items = data?.listings.items ?? [];
    const totalItems = data?.listings.totalItems ?? 0;
    const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));

    const storeScopes = useMemo(
        () => items.map(item => ({ kind: 'STORE' as const, storeId: item.storeId })),
        [items],
    );
    const { labelFor } = useScopeLabels(storeScopes);

    const statusMutation = useSetListingStatus({
        invalidateQueryKeys: invalidateKeys,
    });

    return {
        canReadListings,
        items,
        totalItems,
        page,
        totalPages,
        setPage,
        isLoading,
        error,
        storeLabel: (storeId: string) => labelFor({ kind: 'STORE', storeId }),
        approve: statusMutation.approve,
        pause: statusMutation.pause,
        resume: statusMutation.resume,
        isPendingFor: statusMutation.isPendingFor,
        getAllowedActions: statusMutation.getAllowedActions,
    };
}
