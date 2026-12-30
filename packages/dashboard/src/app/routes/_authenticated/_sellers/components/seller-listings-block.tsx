import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { Store } from 'lucide-react';

import { ListingStatusActions } from '../../../../common/listings/listing-status-actions.js';
import { ListingStatusBadge } from '../../../../common/listings/listing-status-badge.js';
import { useSellerListings } from '../hooks/use-seller-listings.js';

export interface SellerListingsBlockProps {
    sellerId: string;
}

export function SellerListingsBlock({ sellerId }: Readonly<SellerListingsBlockProps>) {
    const {
        canReadListings,
        items,
        totalItems,
        page,
        totalPages,
        setPage,
        isLoading,
        error,
        approve,
        pause,
        resume,
        isPendingFor,
        getAllowedActions,
    } = useSellerListings(sellerId);

    if (!canReadListings) {
        return null;
    }

    if (isLoading) {
        return <LoadingState rows={2} />;
    }

    if (error) {
        return (
            <ErrorState
                size="sm"
                title={<Trans>Failed to load listings</Trans>}
                data-testid="seller-listings-error"
            />
        );
    }

    if (!items.length) {
        return (
            <EmptyState
                size="sm"
                icon={<Store />}
                title={<Trans>No listings</Trans>}
                data-testid="seller-listings-empty"
            />
        );
    }

    return (
        <div className="space-y-3" data-testid="seller-listings-table">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>
                            <Trans>Variant</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Store</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Status</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Actions</Trans>
                        </TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {items.map(listing => (
                        <TableRow key={listing.id}>
                            <TableCell>
                                {listing.productVariant ? (
                                    <div className="flex flex-col">
                                        <Link
                                            to="/product-variants/$id"
                                            params={{ id: listing.productVariant.id }}
                                            className="hover:underline font-medium"
                                        >
                                            {listing.productVariant.name}
                                        </Link>
                                        {listing.productVariant.sku ? (
                                            <span className="text-xs text-muted-foreground">
                                                {listing.productVariant.sku}
                                            </span>
                                        ) : null}
                                    </div>
                                ) : (
                                    <span>{listing.productVariantId}</span>
                                )}
                            </TableCell>
                            <TableCell>
                                <StoreCodeLabel code={listing.store.code} />
                            </TableCell>
                            <TableCell>
                                <ListingStatusBadge status={listing.status} />
                            </TableCell>
                            <TableCell>
                                <ListingStatusActions
                                    listingId={listing.id}
                                    actions={getAllowedActions(listing)}
                                    isPending={isPendingFor(listing.id)}
                                    onApprove={approve}
                                    onPause={pause}
                                    onResume={resume}
                                />
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {totalPages > 1 ? (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                    <span>
                        <Trans>
                            Page {page} of {totalPages} ({totalItems} total)
                        </Trans>
                    </span>
                    <div className="flex gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={page <= 1}
                            onClick={() => setPage(p => Math.max(1, p - 1))}
                        >
                            <Trans>Previous</Trans>
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={page >= totalPages}
                            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                        >
                            <Trans>Next</Trans>
                        </Button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
