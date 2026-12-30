import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import {
    ProductStoreListingRow,
    ProductVariantStoreListingRow,
    useProductStoreListings,
    useProductVariantStoreListings,
} from '@/vdb/hooks/use-store-listings.js';
import {
    getStoreListingActions,
    getTargetStatusForAction,
    ListingStatus,
    StoreListingAction,
    StoreListingStatus,
} from '@/vdb/utils/store-listings.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';

function StoreListingStatusBadge({
    status,
    implicit,
}: Readonly<{ status: StoreListingStatus; implicit: boolean }>) {
    const { t } = useLingui();
    const tone = status === 'LISTED' ? 'success' : status === 'PAUSED' ? 'warning' : 'neutral';
    const label = status === 'LISTED' ? t`Listed` : status === 'PAUSED' ? t`Paused` : t`Not listed`;
    return (
        <div className="flex items-center gap-1.5">
            <StatusBadge tone={tone}>{label}</StatusBadge>
            {implicit && (
                <Badge variant="outline">
                    <Trans>Implicit</Trans>
                </Badge>
            )}
        </div>
    );
}

function SellerListingStatusBadge({ status }: Readonly<{ status: ListingStatus }>) {
    const { t } = useLingui();
    const tone = status === 'LISTED' ? 'success' : status === 'PENDING' ? 'warning' : 'neutral';
    const label = status === 'LISTED' ? t`Listed` : status === 'PENDING' ? t`Pending` : t`Paused`;
    return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

function StoreListingActionButtons({
    storeId,
    status,
    implicit,
    canUpdate,
    disabled,
    onAction,
}: Readonly<{
    storeId: string;
    status: StoreListingStatus;
    implicit: boolean;
    canUpdate: boolean;
    disabled: boolean;
    onAction: (storeId: string, targetStatus: StoreListingStatus) => void;
}>) {
    const { t } = useLingui();
    if (!canUpdate) {
        return null;
    }
    const actions = getStoreListingActions(status, implicit);
    const labels: Record<StoreListingAction, string> = {
        list: t`List`,
        pause: t`Pause`,
        resume: t`Resume`,
        unlist: t`Unlist`,
    };
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            {actions.map(action => (
                <Button
                    key={action}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => onAction(storeId, getTargetStatusForAction(action))}
                >
                    {labels[action]}
                </Button>
            ))}
        </div>
    );
}

function StoreListingsToolbar({
    showSearch,
    searchTerm,
    onSearchChange,
}: Readonly<{
    showSearch: boolean;
    searchTerm: string;
    onSearchChange: (value: string) => void;
}>) {
    const { t } = useLingui();
    if (!showSearch) {
        return null;
    }
    return (
        <div className="max-w-xs">
            <Input
                value={searchTerm}
                onChange={e => onSearchChange(e.target.value)}
                placeholder={t`Filter Stores...`}
                data-testid="store-listings-search"
            />
        </div>
    );
}

function StoreListingsStateView({
    state,
    children,
}: Readonly<{ state: { isLoading: boolean; isError: boolean; items: unknown[] }; children: ReactNode }>) {
    if (state.isLoading) {
        return <LoadingState variant="spinner" label={<Trans>Loading Stores...</Trans>} />;
    }
    if (state.isError) {
        return (
            <ErrorState
                size="sm"
                title={<Trans>Failed to load Store listings.</Trans>}
                data-testid="store-listings-error"
            />
        );
    }
    if (state.items.length === 0) {
        return <EmptyState size="sm" title={<Trans>No Stores found.</Trans>} />;
    }
    return children;
}

function StoreListingsPagination({
    page,
    totalPages,
    totalItems,
    isFetching,
    onPageChange,
}: Readonly<{
    page: number;
    totalPages: number;
    totalItems: number;
    isFetching: boolean;
    onPageChange: (nextPage: number) => void;
}>) {
    if (totalPages <= 1) {
        return null;
    }
    return (
        <div className="flex items-center justify-between pt-2 text-sm text-muted-foreground">
            <span>
                <Trans>
                    Page {page + 1} of {totalPages} (
                    <Plural value={totalItems} one="# Store" other="# Stores" />)
                </Trans>
            </span>
            <div className="flex items-center gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={page <= 0 || isFetching}
                    onClick={() => onPageChange(page - 1)}
                >
                    <Trans>Previous</Trans>
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={page + 1 >= totalPages || isFetching}
                    onClick={() => onPageChange(page + 1)}
                >
                    <Trans>Next</Trans>
                </Button>
            </div>
        </div>
    );
}

/**
 * @description
 * Props for {@link ProductStoreListingsBlock}.
 *
 * @docsCategory components
 * @docsPage StoreListingsBlock
 * @since 4.0.0
 */
export interface ProductStoreListingsBlockProps {
    productId: string;
    /** When true, hides shop-listing mutations (Seller-owned products are listed via Seller Listings). */
    isSellerOwned?: boolean;
}

/**
 * @description
 * Paged table showing where a Product is listed, paused, or not listed across Stores, with
 * per-Store list, pause, resume, unlist, and pending seller listing approval actions.
 *
 * @docsCategory components
 * @docsPage StoreListingsBlock
 * @since 4.0.0
 */
export function ProductStoreListingsBlock({
    productId,
    isSellerOwned = false,
}: Readonly<ProductStoreListingsBlockProps>) {
    const { t } = useLingui();
    const state = useProductStoreListings(productId);
    const storeCodeLabel = useStoreCodeLabel();
    const showSearch =
        !state.isStoreScoped && (state.totalItems > state.pageSize || state.searchTerm.length > 0);

    return (
        <div className="flex flex-col gap-3" data-testid="product-stores-block">
            <StoreListingsToolbar
                showSearch={showSearch}
                searchTerm={state.searchTerm}
                onSearchChange={state.setSearchTerm}
            />
            <StoreListingsStateView state={state}>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Store</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Status</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Variants</Trans>
                            </TableHead>
                            <TableHead className="text-end">
                                <Trans>Actions</Trans>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {state.items.map((row: ProductStoreListingRow) => (
                            <TableRow key={row.storeId} data-testid={`store-listing-row-${row.storeCode}`}>
                                <TableCell className="font-medium">{storeCodeLabel(row.storeCode)}</TableCell>
                                <TableCell>
                                    <StoreListingStatusBadge status={row.status} implicit={row.implicit} />
                                </TableCell>
                                <TableCell className="text-sm text-muted-foreground">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span>
                                            <Trans>
                                                {row.variants.listed} listed, {row.variants.paused} paused,{' '}
                                                {row.variants.notListed} not listed
                                            </Trans>
                                        </span>
                                        {row.pendingSellerListings > 0 && (
                                            <StatusBadge tone="warning">
                                                <Trans>{row.pendingSellerListings} pending</Trans>
                                            </StatusBadge>
                                        )}
                                    </div>
                                </TableCell>
                                <TableCell>
                                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                                        {!isSellerOwned && (
                                            <StoreListingActionButtons
                                                storeId={row.storeId}
                                                status={row.status}
                                                implicit={row.implicit}
                                                canUpdate={state.canUpdateInStore(row.storeId)}
                                                disabled={state.isMutating}
                                                onAction={state.setStoreStatus}
                                            />
                                        )}
                                        {row.pendingSellerListings > 0 &&
                                            state.approvePendingForStore &&
                                            state.canApproveListingInStore(row.storeId) && (
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    disabled={state.isMutating}
                                                    onClick={() =>
                                                        state.approvePendingForStore?.(row.storeId)
                                                    }
                                                >
                                                    <Trans>Approve pending</Trans>
                                                </Button>
                                            )}
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </StoreListingsStateView>
            <StoreListingsPagination
                page={state.page}
                totalPages={state.totalPages}
                totalItems={state.totalItems}
                isFetching={state.isFetching}
                onPageChange={state.setPage}
            />
        </div>
    );
}

/**
 * @description
 * Props for {@link ProductVariantStoreListingsBlock}.
 *
 * @docsCategory components
 * @docsPage StoreListingsBlock
 * @since 4.0.0
 */
export interface ProductVariantStoreListingsBlockProps {
    productVariantId: string;
    /** When true, hides shop-listing mutations (Seller-owned variants are listed via Seller Listings). */
    isSellerOwned?: boolean;
}

/**
 * @description
 * Paged table showing where a ProductVariant is listed, paused, or not listed across Stores,
 * together with any Seller Listings in each Store and their approval/pause/resume actions.
 *
 * @docsCategory components
 * @docsPage StoreListingsBlock
 * @since 4.0.0
 */
export function ProductVariantStoreListingsBlock({
    productVariantId,
    isSellerOwned = false,
}: Readonly<ProductVariantStoreListingsBlockProps>) {
    const { t } = useLingui();
    const state = useProductVariantStoreListings(productVariantId);
    const storeCodeLabel = useStoreCodeLabel();
    const { scope } = useScope();
    // The shop's own offer is not the concern of a Seller
    const isSellerScope = scope?.kind === 'SELLER';
    const showSearch =
        !state.isStoreScoped && (state.totalItems > state.pageSize || state.searchTerm.length > 0);

    return (
        <div className="flex flex-col gap-3" data-testid="variant-stores-block">
            <StoreListingsToolbar
                showSearch={showSearch}
                searchTerm={state.searchTerm}
                onSearchChange={state.setSearchTerm}
            />
            <StoreListingsStateView state={state}>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Store</Trans>
                            </TableHead>
                            {isSellerScope ? null : (
                                <TableHead>
                                    <Trans>Shop listing</Trans>
                                </TableHead>
                            )}
                            <TableHead>
                                <Trans>Seller listings</Trans>
                            </TableHead>
                            <TableHead className="text-end">
                                <Trans>Actions</Trans>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {state.items.map((row: ProductVariantStoreListingRow) => (
                            <TableRow key={row.storeId} data-testid={`store-listing-row-${row.storeCode}`}>
                                <TableCell className="font-medium">{storeCodeLabel(row.storeCode)}</TableCell>
                                {isSellerScope ? null : (
                                    <TableCell>
                                        <StoreListingStatusBadge
                                            status={row.status}
                                            implicit={row.implicit}
                                        />
                                    </TableCell>
                                )}
                                <TableCell>
                                    {row.sellerListings.length === 0 ? (
                                        <span className="text-sm text-muted-foreground">—</span>
                                    ) : (
                                        <div className="flex flex-col gap-1.5">
                                            {row.sellerListings.map(listing => (
                                                <div
                                                    key={listing.id}
                                                    className="flex flex-wrap items-center gap-2 text-sm"
                                                >
                                                    <span>
                                                        {listing.seller?.name ??
                                                            listing.sellerId ??
                                                            listing.id}
                                                    </span>
                                                    <SellerListingStatusBadge status={listing.status} />
                                                    {listing.status === 'PENDING' &&
                                                        state.canApproveListingInStore(row.storeId) && (
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                disabled={state.isMutating}
                                                                onClick={() =>
                                                                    state.setSellerListingStatus(
                                                                        listing.id,
                                                                        'LISTED',
                                                                    )
                                                                }
                                                            >
                                                                <Trans>Approve</Trans>
                                                            </Button>
                                                        )}
                                                    {listing.status === 'LISTED' &&
                                                        state.canUpdateListingInStore(row.storeId) && (
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                disabled={state.isMutating}
                                                                onClick={() =>
                                                                    state.setSellerListingStatus(
                                                                        listing.id,
                                                                        'PAUSED',
                                                                    )
                                                                }
                                                            >
                                                                <Trans>Pause</Trans>
                                                            </Button>
                                                        )}
                                                    {listing.status === 'PAUSED' &&
                                                        state.canUpdateListingInStore(row.storeId) && (
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                disabled={state.isMutating}
                                                                onClick={() =>
                                                                    state.setSellerListingStatus(
                                                                        listing.id,
                                                                        'LISTED',
                                                                    )
                                                                }
                                                            >
                                                                <Trans>Resume</Trans>
                                                            </Button>
                                                        )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </TableCell>
                                <TableCell>
                                    <div className="flex justify-end">
                                        {!isSellerOwned && (
                                            <StoreListingActionButtons
                                                storeId={row.storeId}
                                                status={row.status}
                                                implicit={row.implicit}
                                                canUpdate={state.canUpdateInStore(row.storeId)}
                                                disabled={state.isMutating}
                                                onAction={state.setStoreStatus}
                                            />
                                        )}
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </StoreListingsStateView>
            <StoreListingsPagination
                page={state.page}
                totalPages={state.totalPages}
                totalItems={state.totalItems}
                isFetching={state.isFetching}
                onPageChange={state.setPage}
            />
        </div>
    );
}
