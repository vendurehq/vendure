import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useMemo } from 'react';

import { ListingStatusActions } from './components/listing-status-actions.js';
import { ListingStatusBadge } from './components/listing-status-badge.js';
import { NewListingDialog } from './components/new-listing-dialog.js';
import { useListings } from './hooks/use-listings.js';
import { listingsListDocument } from './listings.graphql.js';

export const Route = createFileRoute('/_authenticated/_listings/listings')({
    component: ListingsPage,
    loader: () => ({ breadcrumb: () => <Trans>Listings</Trans> }),
});

function StoreCell({ storeId }: Readonly<{ storeId: string }>) {
    const scopes = useMemo(() => [{ kind: 'STORE' as const, storeId }], [storeId]);
    const { labelFor } = useScopeLabels(scopes);
    return <span>{labelFor({ kind: 'STORE', storeId })}</span>;
}

function ListingsPage() {
    const { t } = useLingui();
    const {
        isSellerScope,
        showPendingPreset,
        showSellerColumn,
        showStoreColumn,
        sellerId,
        storeId,
        canCreateListing,
        pendingOnly,
        togglePendingOnly,
        transformVariables,
        createListing,
        isCreating,
        approve,
        pause,
        resume,
        pendingListingId,
        getAllowedActions,
    } = useListings();

    return (
        <ListPage
            pageId="listing-list"
            title={isSellerScope ? <Trans>My listings</Trans> : <Trans>Listings</Trans>}
            listQuery={listingsListDocument}
            route={Route}
            defaultSort={[{ id: 'updatedAt', desc: true }]}
            transformVariables={transformVariables}
            transformQueryKey={queryKey => [...queryKey, pendingOnly, isSellerScope]}
            customizeColumns={{
                productVariant: {
                    header: () => <Trans>Variant</Trans>,
                    meta: { dependencies: ['productVariantId'] },
                    cell: ({ row }) => {
                        const variant = row.original.productVariant;
                        if (!variant) {
                            return <span>{row.original.productVariantId}</span>;
                        }
                        return (
                            <div className="flex flex-col">
                                <Link
                                    to="/product-variants/$id"
                                    params={{ id: variant.id }}
                                    className="hover:underline font-medium"
                                >
                                    {variant.name}
                                </Link>
                                {variant.sku ? (
                                    <span className="text-xs text-muted-foreground">{variant.sku}</span>
                                ) : null}
                            </div>
                        );
                    },
                },
                seller: {
                    header: () => <Trans>Seller</Trans>,
                    cell: ({ row }) => {
                        const seller = row.original.seller;
                        return seller ? <Badge variant="outline">{seller.name}</Badge> : null;
                    },
                },
                storeId: {
                    header: () => <Trans>Store</Trans>,
                    cell: ({ row }) => <StoreCell storeId={row.original.storeId} />,
                },
                status: {
                    header: () => <Trans>Status</Trans>,
                    cell: ({ row }) => <ListingStatusBadge status={row.original.status} />,
                },
            }}
            additionalColumns={{
                actions: {
                    header: () => <Trans>Actions</Trans>,
                    meta: { dependencies: ['status', 'storeId', 'sellerId'] },
                    cell: ({ row }) => {
                        const listing = row.original;
                        const actions = getAllowedActions(listing);
                        return (
                            <ListingStatusActions
                                listingId={listing.id}
                                actions={actions}
                                isPending={pendingListingId === listing.id}
                                onApprove={id => void approve(id)}
                                onPause={id => void pause(id)}
                                onResume={id => void resume(id)}
                            />
                        );
                    },
                },
            }}
            defaultVisibility={{
                id: false,
                createdAt: false,
                updatedAt: false,
                productVariantId: false,
                sellerId: false,
                seller: showSellerColumn,
                storeId: showStoreColumn,
            }}
            facetedFilters={{
                status: {
                    title: t`Status`,
                    options: [
                        { label: t`Pending`, value: 'PENDING' },
                        { label: t`Approved`, value: 'APPROVED' },
                        { label: t`Paused`, value: 'PAUSED' },
                    ],
                },
            }}
        >
            {showPendingPreset ? (
                <ActionBarItem itemId="pending-preset-button">
                    <Button
                        type="button"
                        variant={pendingOnly ? 'default' : 'outline'}
                        aria-pressed={pendingOnly}
                        onClick={togglePendingOnly}
                        data-testid="listings-pending-preset"
                    >
                        <Trans>Pending</Trans>
                    </Button>
                </ActionBarItem>
            ) : null}
            {canCreateListing && sellerId ? (
                <ActionBarItem itemId="create-listing-button" requiresPermission={['UpdateListing']}>
                    <NewListingDialog
                        sellerId={sellerId}
                        defaultStoreId={storeId}
                        isCreating={isCreating}
                        onCreate={createListing}
                    />
                </ActionBarItem>
            ) : null}
        </ListPage>
    );
}
