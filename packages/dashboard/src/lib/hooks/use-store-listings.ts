import { api } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import {
    pendingListingsForVariantsInStoreDocument,
    productStoreListingsDocument,
    productVariantIdsForPendingListingsDocument,
    productVariantStoreListingsDocument,
    setListingStatusDocument,
    setProductsStoreListingDocument,
    setProductVariantsStoreListingDocument,
} from '@/vdb/graphql/store-listings.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissionScopesByName } from '@/vdb/hooks/use-permission-scopes-by-name.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { hasAllowedPermissionInStore } from '@/vdb/utils/permissions-in-store.js';
import {
    filterRowsForActiveScope,
    SellerListingStatus,
    STORE_LISTINGS_PAGE_SIZE,
    StoreListingStatus,
} from '@/vdb/utils/store-listings.js';
import { useLingui } from '@lingui/react/macro';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

const SEARCH_DEBOUNCE_MS = 250;

/**
 * @description
 * A single Store row returned by `productStoreListings`.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export type ProductStoreListingRow = ResultOf<
    typeof productStoreListingsDocument
>['productStoreListings']['items'][number];

/**
 * @description
 * A single Store row returned by `productVariantStoreListings`.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export type ProductVariantStoreListingRow = ResultOf<
    typeof productVariantStoreListingsDocument
>['productVariantStoreListings']['items'][number];

/**
 * @description
 * Common return shape shared by {@link useProductStoreListings} and {@link useProductVariantStoreListings}.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export interface StoreListingsState<TRow> {
    items: TRow[];
    totalItems: number;
    page: number;
    pageSize: number;
    totalPages: number;
    setPage: (page: number) => void;
    searchTerm: string;
    setSearchTerm: (term: string) => void;
    isLoading: boolean;
    isFetching: boolean;
    isMutating: boolean;
    isStoreScoped: boolean;
    canUpdateInStore: (storeId: string) => boolean;
    canApproveListingInStore: (storeId: string) => boolean;
    canUpdateListingInStore: (storeId: string) => boolean;
    setStoreStatus: (storeId: string, status: StoreListingStatus) => void;
    setSellerListingStatus: (listingId: string, status: SellerListingStatus) => void;
    approvePendingForStore?: (storeId: string) => void;
}

function useStoreListingPermissions() {
    const { scopes } = useAuth();
    const scopesByName = usePermissionScopesByName();

    const canUpdateInStore = useCallback(
        (storeId: string) =>
            hasAllowedPermissionInStore(scopes, storeId, ['UpdateCatalog', 'UpdateProduct'], scopesByName),
        [scopes, scopesByName],
    );

    const canApproveListingInStore = useCallback(
        (storeId: string) =>
            hasAllowedPermissionInStore(scopes, storeId, ['ApproveListing'], scopesByName),
        [scopes, scopesByName],
    );

    const canUpdateListingInStore = useCallback(
        (storeId: string) =>
            hasAllowedPermissionInStore(scopes, storeId, ['UpdateListing'], scopesByName),
        [scopes, scopesByName],
    );

    return { canUpdateInStore, canApproveListingInStore, canUpdateListingInStore };
}

/**
 * @description
 * Loads paged per-Store listing status for a Product via `productStoreListings`, and provides
 * mutations to list, pause, resume, unlist, and approve pending Seller Listings in each Store.
 * In a Store scope, the result is narrowed to the active Store only.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export function useProductStoreListings(
    productId: string,
    pageSize = STORE_LISTINGS_PAGE_SIZE,
): StoreListingsState<ProductStoreListingRow> {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const { scope, store } = useScope();
    const isStoreScoped = scope?.kind === 'STORE';
    const activeStoreId = isStoreScoped ? store?.id : undefined;

    const [page, setPage] = useState(0);
    const [searchTerm, setSearchTermState] = useState('');
    const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);

    const setSearchTerm = useCallback((term: string) => {
        setSearchTermState(term);
        setPage(0);
    }, []);

    useEffect(() => {
        setPage(0);
    }, [productId, activeStoreId]);

    const storeCodeFilter = isStoreScoped ? store?.code : debouncedSearch || undefined;
    const queryKey = useMemo(
        () => ['productStoreListings', productId, activeStoreId ?? 'all', page, pageSize, storeCodeFilter ?? ''],
        [productId, activeStoreId, page, pageSize, storeCodeFilter],
    );

    const query = useQuery({
        queryKey,
        queryFn: () =>
            api.query(productStoreListingsDocument, {
                productId,
                options: {
                    skip: page * pageSize,
                    take: pageSize,
                    storeCode: storeCodeFilter,
                },
            }),
        enabled: !!productId,
        placeholderData: keepPreviousData,
    });

    const invalidate = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['productStoreListings', productId] });
        void queryClient.invalidateQueries({ queryKey: ['productVariantStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: ['DetailPage', 'product'] });
    }, [queryClient, productId]);

    const statusMutation = useMutation({
        mutationFn: ({ storeId, status }: { storeId: string; status: StoreListingStatus }) =>
            api.mutate(setProductsStoreListingDocument, {
                input: { productIds: [productId], storeIds: [storeId], status },
            }),
        onSuccess: (_data, { status }) => {
            const messages: Record<StoreListingStatus, string> = {
                LISTED: t`Product listed in Store`,
                PAUSED: t`Product paused in Store`,
                NOT_LISTED: t`Product unlisted from Store`,
            };
            toast.success(messages[status]);
            invalidate();
        },
        onError: error => {
            toast.error(t`Failed to update Store listing: ${error.message}`);
        },
    });

    const sellerListingMutation = useMutation({
        mutationFn: ({ listingId, status }: { listingId: string; status: SellerListingStatus }) =>
            api.mutate(setListingStatusDocument, { id: listingId, status }),
        onSuccess: () => {
            toast.success(t`Seller listing status updated`);
            invalidate();
        },
        onError: error => {
            toast.error(t`Failed to update seller listing: ${error.message}`);
        },
    });

    const approvePendingMutation = useMutation({
        mutationFn: async (storeId: string) => {
            const productRes = await api.query(productVariantIdsForPendingListingsDocument, { productId });
            const variantIds = productRes.product?.variantList.items.map(v => v.id) ?? [];
            if (variantIds.length === 0) {
                return 0;
            }
            const pendingRes = await api.query(pendingListingsForVariantsInStoreDocument, {
                options: {
                    filter: {
                        storeId: { eq: storeId },
                        status: { eq: 'PENDING' },
                        productVariantId: { in: variantIds },
                    },
                    take: 100,
                },
            });
            const pendingItems = pendingRes.listings.items;
            for (const item of pendingItems) {
                await api.mutate(setListingStatusDocument, { id: item.id, status: 'APPROVED' });
            }
            return pendingItems.length;
        },
        onSuccess: count => {
            if (count > 0) {
                toast.success(t`Approved ${count} pending seller listings`);
            }
            invalidate();
        },
        onError: error => {
            toast.error(t`Failed to approve pending listings: ${error.message}`);
        },
    });

    const permissions = useStoreListingPermissions();

    const filtered = useMemo(
        () =>
            filterRowsForActiveScope(
                query.data?.productStoreListings.items ?? [],
                query.data?.productStoreListings.totalItems ?? 0,
                activeStoreId,
            ),
        [query.data, activeStoreId],
    );

    const totalPages = Math.max(1, Math.ceil(filtered.totalItems / pageSize));

    const setStoreStatus = useCallback(
        (storeId: string, status: StoreListingStatus) => {
            statusMutation.mutate({ storeId, status });
        },
        [statusMutation.mutate],
    );

    const setSellerListingStatus = useCallback(
        (listingId: string, status: SellerListingStatus) => {
            sellerListingMutation.mutate({ listingId, status });
        },
        [sellerListingMutation.mutate],
    );

    const approvePendingForStore = useCallback(
        (storeId: string) => {
            approvePendingMutation.mutate(storeId);
        },
        [approvePendingMutation.mutate],
    );

    return {
        items: filtered.items,
        totalItems: filtered.totalItems,
        page,
        pageSize,
        totalPages,
        setPage,
        searchTerm,
        setSearchTerm,
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        isMutating:
            statusMutation.isPending || sellerListingMutation.isPending || approvePendingMutation.isPending,
        isStoreScoped,
        ...permissions,
        setStoreStatus,
        setSellerListingStatus,
        approvePendingForStore,
    };
}

/**
 * @description
 * Loads paged per-Store listing status (and Seller Listings) for a ProductVariant via
 * `productVariantStoreListings`, and provides mutations to list, pause, resume, unlist, and
 * approve/pause/resume Seller Listings in each Store.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export function useProductVariantStoreListings(
    productVariantId: string,
    pageSize = STORE_LISTINGS_PAGE_SIZE,
): StoreListingsState<ProductVariantStoreListingRow> {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const { scope, store } = useScope();
    const isStoreScoped = scope?.kind === 'STORE';
    const activeStoreId = isStoreScoped ? store?.id : undefined;

    const [page, setPage] = useState(0);
    const [searchTerm, setSearchTermState] = useState('');
    const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);

    const setSearchTerm = useCallback((term: string) => {
        setSearchTermState(term);
        setPage(0);
    }, []);

    useEffect(() => {
        setPage(0);
    }, [productVariantId, activeStoreId]);

    const storeCodeFilter = isStoreScoped ? store?.code : debouncedSearch || undefined;
    const queryKey = useMemo(
        () => [
            'productVariantStoreListings',
            productVariantId,
            activeStoreId ?? 'all',
            page,
            pageSize,
            storeCodeFilter ?? '',
        ],
        [productVariantId, activeStoreId, page, pageSize, storeCodeFilter],
    );

    const query = useQuery({
        queryKey,
        queryFn: () =>
            api.query(productVariantStoreListingsDocument, {
                productVariantId,
                options: {
                    skip: page * pageSize,
                    take: pageSize,
                    storeCode: storeCodeFilter,
                },
            }),
        enabled: !!productVariantId,
        placeholderData: keepPreviousData,
    });

    const invalidate = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['productVariantStoreListings', productVariantId] });
        void queryClient.invalidateQueries({ queryKey: ['productStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: ['DetailPage', 'productVariant'] });
    }, [queryClient, productVariantId]);

    const statusMutation = useMutation({
        mutationFn: ({ storeId, status }: { storeId: string; status: StoreListingStatus }) =>
            api.mutate(setProductVariantsStoreListingDocument, {
                input: { productVariantIds: [productVariantId], storeIds: [storeId], status },
            }),
        onSuccess: (_data, { status }) => {
            const messages: Record<StoreListingStatus, string> = {
                LISTED: t`Variant listed in Store`,
                PAUSED: t`Variant paused in Store`,
                NOT_LISTED: t`Variant unlisted from Store`,
            };
            toast.success(messages[status]);
            invalidate();
        },
        onError: error => {
            toast.error(t`Failed to update Store listing: ${error.message}`);
        },
    });

    const sellerListingMutation = useMutation({
        mutationFn: ({ listingId, status }: { listingId: string; status: SellerListingStatus }) =>
            api.mutate(setListingStatusDocument, { id: listingId, status }),
        onSuccess: () => {
            toast.success(t`Seller listing status updated`);
            invalidate();
        },
        onError: error => {
            toast.error(t`Failed to update seller listing: ${error.message}`);
        },
    });

    const permissions = useStoreListingPermissions();

    const filtered = useMemo(
        () =>
            filterRowsForActiveScope(
                query.data?.productVariantStoreListings.items ?? [],
                query.data?.productVariantStoreListings.totalItems ?? 0,
                activeStoreId,
            ),
        [query.data, activeStoreId],
    );

    const totalPages = Math.max(1, Math.ceil(filtered.totalItems / pageSize));

    const setStoreStatus = useCallback(
        (storeId: string, status: StoreListingStatus) => {
            statusMutation.mutate({ storeId, status });
        },
        [statusMutation.mutate],
    );

    const setSellerListingStatus = useCallback(
        (listingId: string, status: SellerListingStatus) => {
            sellerListingMutation.mutate({ listingId, status });
        },
        [sellerListingMutation.mutate],
    );

    return {
        items: filtered.items,
        totalItems: filtered.totalItems,
        page,
        pageSize,
        totalPages,
        setPage,
        searchTerm,
        setSearchTerm,
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        isMutating: statusMutation.isPending || sellerListingMutation.isPending,
        isStoreScoped,
        ...permissions,
        setStoreStatus,
        setSellerListingStatus,
    };
}
