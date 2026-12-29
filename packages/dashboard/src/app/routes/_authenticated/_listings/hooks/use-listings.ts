import { PaginatedListDataTableKey } from '@/vdb/components/shared/paginated-list-data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useSetListingStatus } from '@/vdb/hooks/use-set-listing-status.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { createListingDocument } from '../listings.graphql.js';

const LISTINGS_INVALIDATION_KEYS = [[PaginatedListDataTableKey]] as const;

export interface ListingsPageMode {
    isSellerScope: boolean;
    isStoreScope: boolean;
    showPendingPreset: boolean;
    showSellerColumn: boolean;
    showStoreColumn: boolean;
    sellerId: string | undefined;
    storeId: string | undefined;
}

/**
 * Pure helper deriving how the Listings page adapts to the active scope. The Store column shows for
 * a Seller, and with several Stores unless the list is of one of them.
 */
export function getListingsPageMode(
    scope: DashboardScope | undefined,
    { severalStores }: { severalStores: boolean },
): ListingsPageMode {
    const isSellerScope = scope?.kind === 'SELLER';
    const isStoreScope = scope?.kind === 'STORE';
    return {
        isSellerScope,
        isStoreScope,
        showPendingPreset: !isSellerScope,
        showSellerColumn: !isSellerScope,
        showStoreColumn: isSellerScope || (severalStores && !isStoreScope),
        sellerId: scope?.kind === 'SELLER' ? scope.sellerId : undefined,
        storeId: scope?.kind === 'STORE' || scope?.kind === 'SELLER' ? scope.storeId : undefined,
    };
}

/**
 * Pure helper combining the ListPage filter with the seller-only and Pending-preset constraints.
 */
export function buildListingFilterVariables<T extends { options?: { filter?: Record<string, any> } }>(
    input: T,
    options: { isSellerScope: boolean; pendingOnly: boolean; sellerId?: string },
): T {
    const extraFilters: Array<Record<string, any>> = [];
    if (options.sellerId) {
        extraFilters.push({ sellerId: { eq: options.sellerId } });
    } else if (!options.isSellerScope) {
        extraFilters.push({ sellerId: { isNull: false } });
    }
    if (options.pendingOnly) {
        extraFilters.push({ status: { eq: 'PENDING' } });
    }
    if (!extraFilters.length) {
        return input;
    }
    const existingFilter = input.options?.filter;
    const hasExistingFilter = existingFilter != null && Object.keys(existingFilter).length > 0;
    const mergedAnd = hasExistingFilter ? [existingFilter, ...extraFilters] : extraFilters;
    return {
        ...input,
        options: {
            ...input.options,
            filter: mergedAnd.length === 1 ? mergedAnd[0] : { _and: mergedAnd },
        },
    };
}

/** A Seller without a role in a Store can't read the Stores, and so not their names. */
export function useHasStoreAccess(): boolean {
    const { scopes } = useAuth();
    return (scopes?.global.length ?? 0) > 0 || (scopes?.stores.length ?? 0) > 0;
}

export function useListings() {
    const { scope } = useScope();
    const { hasPermissions } = usePermissions();
    const queryClient = useQueryClient();
    const { t } = useLingui();
    const severalStores = useStoreCount() > 1;
    const mode = useMemo(() => getListingsPageMode(scope, { severalStores }), [scope, severalStores]);
    const [pendingOnly, setPendingOnly] = useState(false);
    const [newDialogOpen, setNewDialogOpen] = useState(false);

    const hasStoreAccess = useHasStoreAccess();
    const stores = useScopeStoreList(newDialogOpen && !mode.storeId && hasStoreAccess);

    const statusMutation = useSetListingStatus({
        invalidateQueryKeys: LISTINGS_INVALIDATION_KEYS,
    });

    const createMutation = useMutation({
        mutationFn: (input: { productVariantId: string; storeId?: string; sellerId: string }) =>
            api.mutate(createListingDocument, { input }),
        onSuccess: async () => {
            toast.success(t`Listing created`);
            await queryClient.invalidateQueries({ queryKey: [PaginatedListDataTableKey] });
        },
        onError: error => {
            toast.error(t`Failed to create listing`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    const togglePendingOnly = useCallback(() => {
        setPendingOnly(prev => !prev);
    }, []);

    const transformVariables = useCallback(
        <T extends { options?: { filter?: Record<string, any> } }>(input: T) =>
            buildListingFilterVariables(input, {
                isSellerScope: mode.isSellerScope,
                pendingOnly: mode.showPendingPreset && pendingOnly,
            }),
        [mode.isSellerScope, mode.showPendingPreset, pendingOnly],
    );

    const canCreateListing = mode.isSellerScope && !!mode.sellerId && hasPermissions(['CreateListing']);

    return {
        ...mode,
        canCreateListing,
        newDialogOpen,
        setNewDialogOpen,
        hasCoveredStores: hasStoreAccess && stores.items.length > 0,
        isLoadingStores: hasStoreAccess && stores.isLoading,
        pendingOnly: mode.showPendingPreset && pendingOnly,
        setPendingOnly,
        togglePendingOnly,
        transformVariables,
        createListing: createMutation.mutateAsync,
        isCreating: createMutation.isPending,
        approve: statusMutation.approve,
        pause: statusMutation.pause,
        resume: statusMutation.resume,
        isPendingFor: statusMutation.isPendingFor,
        getAllowedActions: statusMutation.getAllowedActions,
    };
}
