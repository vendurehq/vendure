import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { EmptyState, ErrorState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { api } from '@/vdb/graphql/api.js';
import {
    ProductVariantStoreListingRow,
    useProductVariantStoreListings,
} from '@/vdb/hooks/use-store-listings.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import {
    formatStoreLabel,
    getStoreListingActions,
    getTargetStatusForAction,
    SellerListingStatus,
    StoreListingAction,
} from '@/vdb/utils/store-listings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries } from '@tanstack/react-query';
import { Ellipsis } from 'lucide-react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { variantStoreStockDocument } from '../variant-prices/variant-prices.graphql.js';

const STORES_PAGE_SIZE = 100;

/**
 * Where the variant is listed and how much stock each Store counts for it, one row per Store, so
 * the page shows every Store at once. The stock is read with each Store's header, as the
 * StockLocationStrategy counts the stock of a Store.
 */
export function VariantStoreRows({
    productVariantId,
    isSellerOwned = false,
}: Readonly<{ productVariantId: string; isSellerOwned?: boolean }>) {
    const { t } = useLingui();
    const state = useProductVariantStoreListings(productVariantId, STORES_PAGE_SIZE);
    const stock = useQueries({
        queries: state.items.map(row => ({
            queryKey: ['variantStockInStore', productVariantId, row.storeId],
            queryFn: () =>
                api.query(
                    variantStoreStockDocument,
                    { id: productVariantId },
                    getScopeHeaders({ kind: 'STORE', storeId: row.storeId }, uiConfig.api),
                ),
        })),
    });
    if (state.isLoading) {
        return (
            <div className="grid gap-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
            </div>
        );
    }
    if (state.isError) {
        return <ErrorState title={t`Could not load the Stores`} description={state.error?.message} />;
    }
    if (!state.items.length) {
        return <EmptyState title={t`The variant is in no Store`} />;
    }
    return (
        <Table data-testid="variant-store-rows">
            <TableHeader>
                <TableRow>
                    <TableHead>
                        <Trans>Store</Trans>
                    </TableHead>
                    <TableHead className="w-40">
                        <Trans>Listing</Trans>
                    </TableHead>
                    <TableHead className="w-32 text-right">
                        <Trans>Stock on hand</Trans>
                    </TableHead>
                    <TableHead className="w-32 text-right">
                        <Trans>Allocated</Trans>
                    </TableHead>
                    <TableHead className="w-12" />
                </TableRow>
            </TableHeader>
            <TableBody>
                {state.items.map((row, index) => {
                    const storeStock = stock[index];
                    const variant = storeStock?.data?.productVariant;
                    return (
                        <TableRow key={row.storeId} data-testid={`variant-store-row-${row.storeCode}`}>
                            <TableCell>
                                <div className="grid gap-0.5">
                                    <span className="font-medium">
                                        {formatStoreLabel(row.storeCode, t`Default channel`)}
                                    </span>
                                    {row.sellerListings.length > 0 && (
                                        <span className="text-xs text-muted-foreground">
                                            {t`Sold by ${row.sellerListings
                                                .map(listing => listing.seller?.name ?? listing.sellerId)
                                                .join(', ')}`}
                                        </span>
                                    )}
                                </div>
                            </TableCell>
                            <TableCell>
                                <ListingStatus row={row} />
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                                {storeStock?.isLoading ? (
                                    <Skeleton className="ml-auto h-[1lh] w-10" />
                                ) : variant ? (
                                    variant.tracksInventory ? (
                                        variant.stockOnHand
                                    ) : (
                                        <span className="text-muted-foreground">
                                            <Trans>Not tracked</Trans>
                                        </span>
                                    )
                                ) : (
                                    '—'
                                )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                                {variant?.tracksInventory ? variant.stockAllocated : '—'}
                            </TableCell>
                            <TableCell>
                                <StoreRowMenu row={row} state={state} isSellerOwned={isSellerOwned} />
                            </TableCell>
                        </TableRow>
                    );
                })}
            </TableBody>
        </Table>
    );
}

function ListingStatus({ row }: Readonly<{ row: ProductVariantStoreListingRow }>) {
    const { t } = useLingui();
    const tone = row.status === 'LISTED' ? 'success' : row.status === 'PAUSED' ? 'warning' : 'neutral';
    const label = row.status === 'LISTED' ? t`Listed` : row.status === 'PAUSED' ? t`Paused` : t`Not listed`;
    return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

interface SellerAction {
    id: string;
    label: string;
    status: SellerListingStatus;
}

function StoreRowMenu({
    row,
    state,
    isSellerOwned,
}: Readonly<{
    row: ProductVariantStoreListingRow;
    state: ReturnType<typeof useProductVariantStoreListings>;
    isSellerOwned: boolean;
}>) {
    const { t } = useLingui();
    const labels: Record<StoreListingAction, string> = {
        list: t`List in Store`,
        pause: t`Pause in Store`,
        resume: t`Resume in Store`,
        unlist: t`Unlist from Store`,
    };
    const actions =
        !isSellerOwned && state.canUpdateInStore(row.storeId)
            ? getStoreListingActions(row.status, row.implicit)
            : [];
    const sellerActions = row.sellerListings.flatMap((listing): SellerAction[] => {
        const name = listing.seller?.name ?? listing.sellerId ?? listing.id;
        if (listing.status === 'PENDING' && state.canApproveListingInStore(row.storeId)) {
            return [{ id: listing.id, label: t`Approve ${name}`, status: 'APPROVED' }];
        }
        if (listing.status === 'APPROVED' && state.canUpdateListingInStore(row.storeId)) {
            return [{ id: listing.id, label: t`Pause ${name}`, status: 'PAUSED' }];
        }
        if (listing.status === 'PAUSED' && state.canUpdateListingInStore(row.storeId)) {
            return [{ id: listing.id, label: t`Resume ${name}`, status: 'APPROVED' }];
        }
        return [];
    });
    if (!actions.length && !sellerActions.length) {
        return null;
    }
    const storeLabel = formatStoreLabel(row.storeCode, t`Default channel`);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={state.isMutating}
                        aria-label={t`Actions for ${storeLabel}`}
                    />
                }
            >
                <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {actions.map(action => (
                    <DropdownMenuItem
                        key={action}
                        onClick={() => state.setStoreStatus(row.storeId, getTargetStatusForAction(action))}
                    >
                        {labels[action]}
                    </DropdownMenuItem>
                ))}
                {actions.length > 0 && sellerActions.length > 0 && <DropdownMenuSeparator />}
                {sellerActions.map(action => (
                    <DropdownMenuItem
                        key={action.id}
                        onClick={() => state.setSellerListingStatus(action.id, action.status)}
                    >
                        {action.label}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
