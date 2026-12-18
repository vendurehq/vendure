import { setListingStatusDocument } from '@/vdb/graphql/listing.graphql.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';

/**
 * @description
 * Status values of a Seller's Listing returned by the Admin API.
 *
 * @docsCategory hooks
 * @docsPage useSetListingStatus
 * @since 4.0.0
 */
export type ListingStatusValue = 'PENDING' | 'APPROVED' | 'PAUSED';

/**
 * @description
 * Actions that change a Seller's Listing status via `setListingStatus`.
 *
 * @docsCategory hooks
 * @docsPage useSetListingStatus
 * @since 4.0.0
 */
export type ListingStatusAction = 'approve' | 'pause' | 'resume';

/**
 * @description
 * Minimal Listing fields needed to determine which status actions the active user may take.
 *
 * @docsCategory hooks
 * @docsPage useSetListingStatus
 * @since 4.0.0
 */
export interface ListingStatusTarget {
    id: string;
    status: ListingStatusValue | string;
    storeId: string;
    sellerId?: string | null;
}

/**
 * @description
 * Options for {@link useSetListingStatus}.
 *
 * @docsCategory hooks
 * @docsPage useSetListingStatus
 * @since 4.0.0
 */
export interface UseSetListingStatusOptions {
    /** Query keys to invalidate after a successful status change. */
    invalidateQueryKeys?: readonly QueryKey[];
    /** Suppress the default success and error toasts. */
    silent?: boolean;
    /** Called after the status change succeeds and queries are invalidated. */
    onSuccess?: (result: { id: string; status: ListingStatusValue }) => void;
    /** Called if the mutation fails. */
    onError?: (error: Error) => void;
}

/**
 * @description
 * Pure helper returning the status actions (`approve`, `pause`, `resume`) allowed for a Seller's
 * Listing in the given scope and permissions. Shop-owned Listings (`sellerId == null`) cannot be
 * changed via `setListingStatus` and return an empty array.
 *
 * @docsCategory hooks
 * @docsPage useSetListingStatus
 * @since 4.0.0
 */
export function getAllowedListingActions(
    listing: Pick<ListingStatusTarget, 'status' | 'storeId' | 'sellerId'>,
    scope: DashboardScope | undefined,
    hasPermissions: (permissions: string[]) => boolean,
): ListingStatusAction[] {
    if (listing.sellerId == null || !scope) {
        return [];
    }
    const actions: ListingStatusAction[] = [];

    if (listing.status === 'PENDING') {
        const canApproveInScope =
            scope.kind === 'GLOBAL' || (scope.kind === 'STORE' && scope.storeId === listing.storeId);
        if (canApproveInScope && hasPermissions(['ApproveListing'])) {
            actions.push('approve');
        }
        return actions;
    }

    const canUpdateInScope =
        scope.kind === 'GLOBAL' ||
        (scope.kind === 'STORE' && scope.storeId === listing.storeId) ||
        (scope.kind === 'SELLER' && scope.sellerId === listing.sellerId);

    if (!canUpdateInScope || !hasPermissions(['UpdateListing'])) {
        return actions;
    }

    if (listing.status === 'APPROVED') {
        actions.push('pause');
    } else if (listing.status === 'PAUSED') {
        actions.push('resume');
    }
    return actions;
}

/**
 * @description
 * Hook wrapping the `setListingStatus` mutation to approve, pause, and resume Seller Listings,
 * along with scope- and permission-aware helpers for determining which actions are allowed on a
 * given Listing. Inside a {@link LocalScopeProvider}, it checks the actions and sends the mutation
 * in the page's scope, such as the Store which the Listings page shows.
 *
 * @docsCategory hooks
 * @docsPage useSetListingStatus
 * @since 4.0.0
 */
export function useSetListingStatus(options: UseSetListingStatusOptions = {}) {
    const { invalidateQueryKeys, silent, onSuccess, onError } = options;
    const { scope } = useScope();
    // Sends the mutation in the page's scope inside a LocalScopeProvider, and in the Dashboard's scope outside one
    const scopedApi = useScopedApi();
    const { hasPermissions } = usePermissions();
    const queryClient = useQueryClient();
    const { t } = useLingui();
    const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());

    const { mutate, mutateAsync, isPending } = useMutation({
        mutationFn: async (variables: {
            id: string;
            status: ListingStatusValue;
            action: ListingStatusAction;
        }) => {
            setPendingIds(prev => {
                const next = new Set(prev);
                next.add(variables.id);
                return next;
            });
            return scopedApi.mutate(setListingStatusDocument, {
                id: variables.id,
                status: variables.status,
            });
        },
        onSuccess: async (data, variables) => {
            if (!silent) {
                if (variables.action === 'approve') {
                    toast.success(t`Listing approved`);
                } else if (variables.action === 'pause') {
                    toast.success(t`Listing paused`);
                } else {
                    toast.success(t`Listing resumed`);
                }
            }
            if (invalidateQueryKeys?.length) {
                await Promise.all(
                    invalidateQueryKeys.map(queryKey => queryClient.invalidateQueries({ queryKey })),
                );
            }
            onSuccess?.({
                id: data.setListingStatus.id,
                status: data.setListingStatus.status as ListingStatusValue,
            });
        },
        onError: error => {
            const err = error instanceof Error ? error : new Error(String(error));
            if (!silent) {
                toast.error(t`Failed to update listing status`, { description: err.message });
            }
            onError?.(err);
        },
        onSettled: (_data, _error, variables) => {
            setPendingIds(prev => {
                if (!prev.has(variables.id)) {
                    return prev;
                }
                const next = new Set(prev);
                next.delete(variables.id);
                return next;
            });
        },
    });

    const approve = useCallback(
        (id: string) => mutate({ id, status: 'APPROVED', action: 'approve' }),
        [mutate],
    );
    const pause = useCallback((id: string) => mutate({ id, status: 'PAUSED', action: 'pause' }), [mutate]);
    const resume = useCallback(
        (id: string) => mutate({ id, status: 'APPROVED', action: 'resume' }),
        [mutate],
    );
    const setStatus = useCallback(
        (id: string, status: ListingStatusValue, action: ListingStatusAction) =>
            mutate({ id, status, action }),
        [mutate],
    );

    const approveAsync = useCallback(
        (id: string) => mutateAsync({ id, status: 'APPROVED', action: 'approve' }),
        [mutateAsync],
    );
    const pauseAsync = useCallback(
        (id: string) => mutateAsync({ id, status: 'PAUSED', action: 'pause' }),
        [mutateAsync],
    );
    const resumeAsync = useCallback(
        (id: string) => mutateAsync({ id, status: 'APPROVED', action: 'resume' }),
        [mutateAsync],
    );

    const isPendingFor = useCallback((id: string) => pendingIds.has(id), [pendingIds]);

    const getAllowedActions = useCallback(
        (listing: Pick<ListingStatusTarget, 'status' | 'storeId' | 'sellerId'>) =>
            getAllowedListingActions(listing, scope, hasPermissions),
        [scope, hasPermissions],
    );

    const canApprove = useCallback(
        (listing: Pick<ListingStatusTarget, 'status' | 'storeId' | 'sellerId'>) =>
            getAllowedActions(listing).includes('approve'),
        [getAllowedActions],
    );
    const canPause = useCallback(
        (listing: Pick<ListingStatusTarget, 'status' | 'storeId' | 'sellerId'>) =>
            getAllowedActions(listing).includes('pause'),
        [getAllowedActions],
    );
    const canResume = useCallback(
        (listing: Pick<ListingStatusTarget, 'status' | 'storeId' | 'sellerId'>) =>
            getAllowedActions(listing).includes('resume'),
        [getAllowedActions],
    );

    return {
        approve,
        pause,
        resume,
        setStatus,
        approveAsync,
        pauseAsync,
        resumeAsync,
        isPending,
        pendingIds,
        isPendingFor,
        getAllowedActions,
        canApprove,
        canPause,
        canResume,
    };
}
