import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { setListingStatusDocument } from '@/vdb/graphql/listing.graphql.js';
import { scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import {
    pendingListingsForVariantsInStoreDocument,
    productStoreListingsDocument,
    productVariantIdsForPendingListingsDocument,
    productVariantStoreListingsDocument,
    setProductsStoreListingDocument,
    setProductVariantsStoreListingDocument,
} from '@/vdb/graphql/store-listings.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { PagedListState, SCOPE_LIST_PAGE_SIZE, usePagedList } from '@/vdb/hooks/use-paged-list.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { usePermissionScopesByName } from '@/vdb/hooks/use-permission-scopes-by-name.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useStoreListHeaders } from '@/vdb/hooks/use-store-list-headers.js';
import {
    hasAllowedPermissionInScope,
    hasAllowedPermissionInStore,
} from '@/vdb/utils/permissions-in-store.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import {
    filterRowsForActiveScope,
    SellerListingStatus,
    STORE_LISTINGS_PAGE_SIZE,
    StoreListingAction,
    StoreListingStatus,
} from '@/vdb/utils/store-listings.js';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

export type { SellerListingStatus, StoreListingAction, StoreListingStatus };

const SEARCH_DEBOUNCE_MS = 250;
const PENDING_APPROVAL_PAGE_SIZE = 50;
const STORE_SCOPE_SCAN_PAGE_SIZE = 50;
const MAX_PENDING_APPROVAL_PAGES = 200;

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
 * Lightweight Store option (`id` and `code`) used by {@link StorePickerDialog}.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export type StorePickerOption = ResultOf<typeof scopeStoreOptionsDocument>['stores']['items'][number];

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
    isError: boolean;
    error: Error | null;
    isMutating: boolean;
    isStoreScoped: boolean;
    canUpdateInStore: (storeId: string) => boolean;
    canApproveListingInStore: (storeId: string) => boolean;
    canUpdateListingInStore: (storeId: string) => boolean;
    setStoreStatus: (storeId: string, status: StoreListingStatus) => void;
    setSellerListingStatus: (listingId: string, status: SellerListingStatus) => void;
    approvePendingForStore?: (storeId: string) => void;
}

function useStoreListingPermissions(updatePermissions: readonly string[]) {
    const { scopes } = useAuth();
    const { scope } = useScope();
    const scopesByName = usePermissionScopesByName();
    const isGlobalScope = scope?.kind === 'GLOBAL';

    const canPerformInStore = useCallback(
        (storeId: string, permissions: readonly string[]) => {
            if (isGlobalScope) {
                // In GLOBAL scope, mutations run without a vendure-store header, so the server's
                // @Allow / canSetListingStatus checks global permissions only.
                return hasAllowedPermissionInScope(scopes, scope, permissions, scopesByName);
            }
            return hasAllowedPermissionInStore(scopes, storeId, permissions, scopesByName);
        },
        [isGlobalScope, scope, scopes, scopesByName],
    );

    const canUpdateInStore = useCallback(
        (storeId: string) => canPerformInStore(storeId, updatePermissions),
        [canPerformInStore, updatePermissions],
    );

    const canApproveListingInStore = useCallback(
        (storeId: string) => canPerformInStore(storeId, ['ApproveListing']),
        [canPerformInStore],
    );

    const canUpdateListingInStore = useCallback(
        (storeId: string) => canPerformInStore(storeId, ['UpdateListing']),
        [canPerformInStore],
    );

    return { canUpdateInStore, canApproveListingInStore, canUpdateListingInStore };
}

/**
 * Fetches all pages of `storeCode`-filtered rows until the exact `activeStoreId` row is found,
 * avoiding substring-match truncation when the default Store is still global on the server.
 */
async function fetchExactStoreRow<TRow extends { storeId: string }>(
    fetchPage: (skip: number, take: number) => Promise<{ items: TRow[]; totalItems: number }>,
    activeStoreId: string,
): Promise<{ items: TRow[]; totalItems: number }> {
    let skip = 0;
    while (true) {
        const res = await fetchPage(skip, STORE_SCOPE_SCAN_PAGE_SIZE);
        const match = res.items.find(item => item.storeId === activeStoreId);
        if (match) {
            return { items: [match], totalItems: 1 };
        }
        skip += res.items.length;
        if (res.items.length < STORE_SCOPE_SCAN_PAGE_SIZE || skip >= res.totalItems) {
            return { items: [], totalItems: 0 };
        }
    }
}

const PRODUCT_UPDATE_PERMISSIONS = ['UpdateCatalog', 'UpdateProduct'] as const;
const VARIANT_UPDATE_PERMISSIONS = ['UpdateCatalog'] as const;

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
    // The page's scope, such as the Store of the variant page's picker
    const scopedApi = useScopedApi();
    const isStoreScoped = scope?.kind === 'STORE';
    const activeStoreId = isStoreScoped ? (scope?.storeId ?? store?.id) : undefined;
    const scopeKey = getScopeKey(scope);

    const [searchTerm, setSearchTermState] = useState('');
    const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);
    const [pageState, setPageState] = useState({ page: 0, search: '' });

    // Derive effective page synchronously with debouncedSearch to avoid an intermediate fetch
    // for page 0 with the old search term while typing from page > 0.
    const page = pageState.search === debouncedSearch ? pageState.page : 0;

    const setPage = useCallback(
        (nextPage: number) => {
            setPageState({ page: nextPage, search: debouncedSearch });
        },
        [debouncedSearch],
    );

    const setSearchTerm = useCallback((term: string) => {
        setSearchTermState(term);
    }, []);

    useEffect(() => {
        setSearchTermState('');
        setPageState({ page: 0, search: '' });
    }, [productId, scopeKey]);

    const storeCodeFilter = isStoreScoped ? store?.code : debouncedSearch || undefined;
    const queryKey = useMemo(
        () => ['productStoreListings', productId, scopeKey, page, pageSize, storeCodeFilter ?? ''],
        [productId, scopeKey, page, pageSize, storeCodeFilter],
    );

    const query = useQuery({
        queryKey,
        queryFn: async () => {
            if (isStoreScoped && activeStoreId) {
                return fetchExactStoreRow(async (skip, take) => {
                    const res = await scopedApi.query(productStoreListingsDocument, {
                        productId,
                        options: { skip, take, storeCode: storeCodeFilter },
                    });
                    return res.productStoreListings;
                }, activeStoreId);
            }
            const res = await scopedApi.query(productStoreListingsDocument, {
                productId,
                options: {
                    skip: page * pageSize,
                    take: pageSize,
                    storeCode: storeCodeFilter,
                },
            });
            return res.productStoreListings;
        },
        enabled: !!productId && (!isStoreScoped || !!store),
        placeholderData: keepPreviousData,
    });

    const invalidate = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['productStoreListings', productId] });
        void queryClient.invalidateQueries({ queryKey: ['productVariantStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: ['DetailPage', 'product'] });
    }, [queryClient, productId]);

    const statusMutation = useMutation({
        mutationFn: ({ storeId, status }: { storeId: string; status: StoreListingStatus }) =>
            scopedApi.mutate(setProductsStoreListingDocument, {
                input: { productIds: [productId], storeIds: [storeId], status },
            }),
        onSuccess: (_data, { status }) => {
            const messages: Record<StoreListingStatus, string> = {
                LISTED: t`Product listed in Store`,
                PAUSED: t`Product paused in Store`,
                NOT_LISTED: t`Product unlisted from Store`,
            };
            toast.success(messages[status]);
        },
        onError: error => {
            toast.error(t`Failed to update Store listing: ${error.message}`);
        },
        onSettled: () => {
            invalidate();
        },
    });

    const sellerListingMutation = useMutation({
        mutationFn: ({ listingId, status }: { listingId: string; status: SellerListingStatus }) =>
            scopedApi.mutate(setListingStatusDocument, { id: listingId, status }),
        onSuccess: () => {
            toast.success(t`Seller listing status updated`);
        },
        onError: error => {
            toast.error(t`Failed to update seller listing: ${error.message}`);
        },
        onSettled: () => {
            invalidate();
        },
    });

    const approvePendingMutation = useMutation({
        mutationFn: async (storeId: string) => {
            const variantIds: string[] = [];
            let variantSkip = 0;
            while (true) {
                const productRes = await scopedApi.query(productVariantIdsForPendingListingsDocument, {
                    productId,
                    options: { skip: variantSkip, take: PENDING_APPROVAL_PAGE_SIZE },
                });
                const list = productRes.product?.variantList;
                if (!list || list.items.length === 0) {
                    break;
                }
                for (const item of list.items) {
                    variantIds.push(item.id);
                }
                variantSkip += list.items.length;
                if (variantSkip >= list.totalItems || list.items.length < PENDING_APPROVAL_PAGE_SIZE) {
                    break;
                }
            }
            if (variantIds.length === 0) {
                return 0;
            }
            let approvedCount = 0;
            for (let i = 0; i < variantIds.length; i += PENDING_APPROVAL_PAGE_SIZE) {
                const chunk = variantIds.slice(i, i + PENDING_APPROVAL_PAGE_SIZE);
                for (let pageIndex = 0; pageIndex < MAX_PENDING_APPROVAL_PAGES; pageIndex++) {
                    const pendingRes = await scopedApi.query(pendingListingsForVariantsInStoreDocument, {
                        options: {
                            filter: {
                                storeId: { eq: storeId },
                                status: { eq: 'PENDING' },
                                productVariantId: { in: chunk },
                            },
                            skip: 0,
                            take: PENDING_APPROVAL_PAGE_SIZE,
                        },
                    });
                    const pendingItems = pendingRes.listings.items;
                    if (pendingItems.length === 0) {
                        break;
                    }
                    for (const item of pendingItems) {
                        await scopedApi.mutate(setListingStatusDocument, { id: item.id, status: 'APPROVED' });
                        approvedCount++;
                    }
                    if (pendingItems.length < PENDING_APPROVAL_PAGE_SIZE) {
                        break;
                    }
                }
            }
            return approvedCount;
        },
        onSuccess: count => {
            if (count > 0) {
                toast.success(
                    plural(count, {
                        one: 'Approved # pending seller listing',
                        other: 'Approved # pending seller listings',
                    }),
                );
            }
        },
        onError: error => {
            toast.error(t`Failed to approve pending listings: ${error.message}`);
        },
        onSettled: () => {
            invalidate();
        },
    });

    const permissions = useStoreListingPermissions(PRODUCT_UPDATE_PERMISSIONS);

    const filtered = useMemo(
        () => filterRowsForActiveScope(query.data?.items ?? [], query.data?.totalItems ?? 0, activeStoreId),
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
        isError: query.isError,
        error: query.error instanceof Error ? query.error : null,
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
    // The page's scope, such as the Store of the variant page's picker
    const scopedApi = useScopedApi();
    const isStoreScoped = scope?.kind === 'STORE';
    const activeStoreId = isStoreScoped ? (scope?.storeId ?? store?.id) : undefined;
    const scopeKey = getScopeKey(scope);

    const [searchTerm, setSearchTermState] = useState('');
    const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS);
    const [pageState, setPageState] = useState({ page: 0, search: '' });

    const page = pageState.search === debouncedSearch ? pageState.page : 0;

    const setPage = useCallback(
        (nextPage: number) => {
            setPageState({ page: nextPage, search: debouncedSearch });
        },
        [debouncedSearch],
    );

    const setSearchTerm = useCallback((term: string) => {
        setSearchTermState(term);
    }, []);

    useEffect(() => {
        setSearchTermState('');
        setPageState({ page: 0, search: '' });
    }, [productVariantId, scopeKey]);

    const storeCodeFilter = isStoreScoped ? store?.code : debouncedSearch || undefined;
    const queryKey = useMemo(
        () => [
            'productVariantStoreListings',
            productVariantId,
            scopeKey,
            page,
            pageSize,
            storeCodeFilter ?? '',
        ],
        [productVariantId, scopeKey, page, pageSize, storeCodeFilter],
    );

    const query = useQuery({
        queryKey,
        queryFn: async () => {
            if (isStoreScoped && activeStoreId) {
                return fetchExactStoreRow(async (skip, take) => {
                    const res = await scopedApi.query(productVariantStoreListingsDocument, {
                        productVariantId,
                        options: { skip, take, storeCode: storeCodeFilter },
                    });
                    return res.productVariantStoreListings;
                }, activeStoreId);
            }
            const res = await scopedApi.query(productVariantStoreListingsDocument, {
                productVariantId,
                options: {
                    skip: page * pageSize,
                    take: pageSize,
                    storeCode: storeCodeFilter,
                },
            });
            return res.productVariantStoreListings;
        },
        enabled: !!productVariantId && (!isStoreScoped || !!store),
        placeholderData: keepPreviousData,
    });

    const invalidate = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['productVariantStoreListings', productVariantId] });
        void queryClient.invalidateQueries({ queryKey: ['productStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: ['DetailPage', 'productVariant'] });
    }, [queryClient, productVariantId]);

    const statusMutation = useMutation({
        mutationFn: ({ storeId, status }: { storeId: string; status: StoreListingStatus }) =>
            scopedApi.mutate(setProductVariantsStoreListingDocument, {
                input: { productVariantIds: [productVariantId], storeIds: [storeId], status },
            }),
        onSuccess: (_data, { status }) => {
            const messages: Record<StoreListingStatus, string> = {
                LISTED: t`Variant listed in Store`,
                PAUSED: t`Variant paused in Store`,
                NOT_LISTED: t`Variant unlisted from Store`,
            };
            toast.success(messages[status]);
        },
        onError: error => {
            toast.error(t`Failed to update Store listing: ${error.message}`);
        },
        onSettled: () => {
            invalidate();
        },
    });

    const sellerListingMutation = useMutation({
        mutationFn: ({ listingId, status }: { listingId: string; status: SellerListingStatus }) =>
            scopedApi.mutate(setListingStatusDocument, { id: listingId, status }),
        onSuccess: () => {
            toast.success(t`Seller listing status updated`);
        },
        onError: error => {
            toast.error(t`Failed to update seller listing: ${error.message}`);
        },
        onSettled: () => {
            invalidate();
        },
    });

    const permissions = useStoreListingPermissions(VARIANT_UPDATE_PERMISSIONS);

    const filtered = useMemo(
        () => filterRowsForActiveScope(query.data?.items ?? [], query.data?.totalItems ?? 0, activeStoreId),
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
        isError: query.isError,
        error: query.error instanceof Error ? query.error : null,
        isMutating: statusMutation.isPending || sellerListingMutation.isPending,
        isStoreScoped,
        ...permissions,
        setStoreStatus,
        setSellerListingStatus,
    };
}

/**
 * @description
 * Paged lightweight Store options (`id` and `code`) for {@link StorePickerDialog}, together with
 * a helper indicating whether the active administrator can run `requiredPermissions` on a Store.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export function useStorePickerOptions(
    enabled: boolean,
    searchTerm: string,
    defaultStoreLabel: string,
    requiredPermissions?: readonly string[],
): PagedListState<StorePickerOption> & { canSelectStore: (storeId: string) => boolean } {
    const { scopes } = useAuth();
    const { scope } = useScope();
    const scopesByName = usePermissionScopesByName();
    const isGlobalScope = scope?.kind === 'GLOBAL';
    const storeHeaders = useStoreListHeaders();

    const fetchPage = useCallback(
        async (skip: number, term: string) => {
            const matchesDefault = !!term && defaultStoreLabel.toLowerCase().includes(term.toLowerCase());
            const filter = term
                ? matchesDefault
                    ? { _or: [{ code: { contains: term } }, { code: { eq: V3_DEFAULT_CHANNEL_CODE } }] }
                    : { code: { contains: term } }
                : undefined;
            const result = await api.query(
                scopeStoreOptionsDocument,
                { options: { skip, take: SCOPE_LIST_PAGE_SIZE, sort: { id: 'ASC' }, filter } },
                storeHeaders,
            );
            return result.stores;
        },
        [defaultStoreLabel, storeHeaders],
    );

    const list = usePagedList<StorePickerOption>(
        ['storePickerOptions', enabled, storeHeaders],
        fetchPage,
        enabled,
        searchTerm,
    );

    const canSelectStore = useCallback(
        (storeId: string) => {
            if (!requiredPermissions || requiredPermissions.length === 0) {
                return true;
            }
            if (isGlobalScope) {
                return hasAllowedPermissionInScope(scopes, scope, requiredPermissions, scopesByName);
            }
            return hasAllowedPermissionInStore(scopes, storeId, requiredPermissions, scopesByName);
        },
        [isGlobalScope, requiredPermissions, scope, scopes, scopesByName],
    );

    return { ...list, canSelectStore };
}

/**
 * @description
 * Options for {@link useListInStoreBulkAction}.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export interface UseListInStoreBulkActionOptions {
    table: any;
    mutationFn: (storeIds: string[]) => Promise<unknown>;
    successMessage: string;
    errorMessage?: string;
    onSuccess?: () => void;
}

/**
 * @description
 * Encapsulates dialog state, scope visibility, and mutation execution for {@link ListInStoreBulkAction}.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export function useListInStoreBulkAction(options: Readonly<UseListInStoreBulkActionOptions>) {
    const { table, mutationFn, successMessage, errorMessage, onSuccess } = options;
    const { t } = useLingui();
    const { refetchPaginatedList } = usePaginatedList();
    const { canUseGlobal, coverage } = useScope();
    const [dialogOpen, setDialogOpen] = useState(false);

    const { mutate, isPending } = useMutation({
        mutationFn,
        onSuccess: () => {
            toast.success(successMessage);
            setDialogOpen(false);
            refetchPaginatedList();
            table.resetRowSelection();
            onSuccess?.();
        },
        onError: error => {
            toast.error(errorMessage ?? t`Failed to update Store listing: ${error.message}`);
        },
    });

    const isVisible = canUseGlobal || coverage.storeIds.length > 0;

    return {
        isVisible,
        dialogOpen,
        setDialogOpen,
        isPending,
        confirm: mutate,
    };
}
