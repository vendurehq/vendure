import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';

import { ListingStatusActions } from '../../../common/listings/listing-status-actions.js';
import { ListingStatusBadge } from '../../../common/listings/listing-status-badge.js';
import { StoreSearchFilterScope } from '../../../common/store-filter/store-filter-scope.js';
import { useStoreFilter } from '../../../common/store-filter/use-store-filter.js';
import { validateStoreListSearch } from '../../../common/store-search.js';
import { VariantLink } from '../../../common/variant-link.js';

import { ListingStockCell } from './components/listing-stock-cell.js';
import { NewListingDialog } from './components/new-listing-dialog.js';
import { useListings } from './hooks/use-listings.js';
import { listingsListDocument } from './listings.graphql.js';

export const Route = createFileRoute('/_authenticated/_listings/listings')({
    component: ListingsPage,
    // The Store the list shows, `all` for every Store, or the Dashboard's scope without one
    validateSearch: validateStoreListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Listings</Trans> }),
});

/** The Listings page works in the Store of its `store` search param, which its Store filter sets. */
function ListingsPage() {
    return (
        <StoreSearchFilterScope>
            <ListingList />
        </StoreSearchFilterScope>
    );
}

function ListingList() {
    const { t } = useLingui();
    const storeFilter = useStoreFilter();
    const {
        isSellerScope,
        showPendingPreset,
        showSellerColumn,
        showStoreColumn,
        sellerId,
        storeId,
        canCreateListing,
        canSetStock,
        newDialogOpen,
        setNewDialogOpen,
        stores,
        isLoadingStores,
        pendingOnly,
        togglePendingOnly,
        transformVariables,
        createListing,
        isCreating,
        approve,
        pause,
        resume,
        isPendingFor,
        getAllowedActions,
    } = useListings();

    return (
        <ListPage
            pageId="listing-list"
            title={isSellerScope ? <Trans>My listings</Trans> : <Trans>Listings</Trans>}
            listQuery={listingsListDocument}
            route={Route}
            defaultSort={[{ id: 'updatedAt', desc: true }]}
            transformVariables={variables => transformVariables(storeFilter.transformVariables(variables))}
            transformQueryKey={queryKey => [...queryKey, pendingOnly, isSellerScope]}
            setTableOptions={options => ({
                ...options,
                state: {
                    ...options.state,
                    columnVisibility: {
                        ...options.state?.columnVisibility,
                        ...(!showSellerColumn ? { seller: false } : {}),
                        ...(!showStoreColumn ? { storeId: false } : {}),
                    },
                },
            })}
            customizeColumns={{
                productVariant: {
                    header: () => <Trans>Variant</Trans>,
                    // The column that names the row takes the width the others leave
                    meta: { dependencies: ['productVariantId'], width: '100%', minWidth: '9.25rem' },
                    cell: ({ row }) => {
                        const variant = row.original.productVariant;
                        if (!variant) {
                            return <span>{row.original.productVariantId}</span>;
                        }
                        return (
                            <VariantLink
                                variant={variant}
                                label={
                                    <span className="flex flex-col">
                                        <span>{variant.name}</span>
                                        {variant.sku ? (
                                            <span className="text-xs text-muted-foreground">
                                                {variant.sku}
                                            </span>
                                        ) : null}
                                    </span>
                                }
                            />
                        );
                    },
                },
                seller: {
                    header: () => <Trans>Seller</Trans>,
                    meta: { width: '12rem' },
                    cell: ({ row }) => {
                        const seller = row.original.seller;
                        return seller ? seller.name : null;
                    },
                },
                store: { meta: { disabled: true } },
                storeId: {
                    header: () => <Trans>Store</Trans>,
                    meta: { width: '10rem', dependencies: ['store'] },
                    // The Store filter picks a Store by its name. A Seller has no Store filter.
                    enableColumnFilter: isSellerScope,
                    cell: ({ row }) => <StoreCodeLabel code={row.original.store.code} />,
                },
                stockLevels: {
                    header: () => <Trans>Stock</Trans>,
                    meta: { dependencies: ['productVariant', 'sellerId'], width: '8rem' },
                    cell: ({ row }) => <ListingStockCell listing={row.original} canSetStock={canSetStock} />,
                },
                status: {
                    header: () => <Trans>Status</Trans>,
                    meta: { width: '8rem', contentInset: 'status-badge' },
                    cell: ({ row }) => <ListingStatusBadge status={row.original.status} />,
                },
            }}
            additionalColumns={{
                ...storeFilter.additionalColumns,
                actions: {
                    header: () => <Trans>Actions</Trans>,
                    meta: { dependencies: ['status', 'storeId', 'sellerId'], width: '12rem' },
                    cell: ({ row }) => {
                        const listing = row.original;
                        const actions = getAllowedActions(listing);
                        return (
                            <ListingStatusActions
                                listingId={listing.id}
                                actions={actions}
                                isPending={isPendingFor(listing.id)}
                                onApprove={approve}
                                onPause={pause}
                                onResume={resume}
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
                ...storeFilter.defaultVisibility,
                seller: true,
                storeId: true,
                stockLevels: true,
            }}
            facetedFilters={{
                ...storeFilter.facetedFilters,
                status: {
                    title: t`Status`,
                    options: [
                        { label: t`Pending`, value: 'PENDING' },
                        { label: t`Listed`, value: 'LISTED' },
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
                <ActionBarItem itemId="create-listing-button" requiresPermission={['CreateListing']}>
                    <NewListingDialog
                        open={newDialogOpen}
                        onOpenChange={setNewDialogOpen}
                        sellerId={sellerId}
                        defaultStoreId={storeId}
                        stores={stores}
                        isLoadingStores={isLoadingStores}
                        isCreating={isCreating}
                        onCreate={createListing}
                    />
                </ActionBarItem>
            ) : null}
        </ListPage>
    );
}
