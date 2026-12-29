import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { ListInStoreBulkAction } from '@/vdb/components/shared/list-in-store-bulk-action.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { setProductsStoreListingDocument } from '@/vdb/graphql/store-listings.graphql.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { PauseIcon, PlayIcon, StoreIcon, TagIcon, XCircleIcon } from 'lucide-react';
import { useState } from 'react';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { DuplicateBulkAction } from '../../../../common/duplicate-bulk-action.js';
import { EditPricesBulkActionItem } from '../../../../common/prices/edit-prices-bulk-action.js';
import { MAX_SOURCE_IDS } from '../../../../common/prices/price-editor-search.js';
import { AssignFacetValuesDialog } from '../../../../common/variants/assign-facet-values-dialog.js';
import {
    deleteProductsDocument,
    getProductsWithFacetValuesByIdsDocument,
    productDetailDocument,
    updateProductsDocument,
} from '../products.graphql.js';

function useInvalidateStoreListings() {
    const queryClient = useQueryClient();
    return () => {
        void queryClient.invalidateQueries({ queryKey: ['productStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: ['productVariantStoreListings'] });
    };
}

export const DeleteProductsBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteProductsDocument}
            entityName={t`products`}
            description={<Trans>This also deletes the variants, in every Store.</Trans>}
            requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

export const ListProductsInStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>List in Store…</Trans>}
            dialogTitle={<Trans>List products in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to list{' '}
                    <Plural value={count} one="# selected product" other="# selected products" /> in.
                </Trans>
            }
            confirmLabel={<Trans>List in Store</Trans>}
            icon={StoreIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selectedRowIds,
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Listed # product in selected Stores',
                other: 'Listed # products in selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const PauseProductsInStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Pause in Store…</Trans>}
            dialogTitle={<Trans>Pause products in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to pause{' '}
                    <Plural value={count} one="# selected product" other="# selected products" /> in.
                </Trans>
            }
            confirmLabel={<Trans>Pause in Store</Trans>}
            icon={PauseIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selectedRowIds,
                        storeIds,
                        status: 'PAUSED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Paused # product in selected Stores',
                other: 'Paused # products in selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const ResumeProductsInStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Resume in Store…</Trans>}
            dialogTitle={<Trans>Resume products in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to resume{' '}
                    <Plural value={count} one="# selected product" other="# selected products" /> in.
                </Trans>
            }
            confirmLabel={<Trans>Resume in Store</Trans>}
            icon={PlayIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selectedRowIds,
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Resumed # product in selected Stores',
                other: 'Resumed # products in selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const UnlistProductsFromStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Unlist from Store…</Trans>}
            dialogTitle={<Trans>Unlist products from Store</Trans>}
            dialogDescription={
                <>
                    <Trans>
                        Select one or more Stores to unlist{' '}
                        <Plural value={count} one="# selected product" other="# selected products" /> from.
                    </Trans>{' '}
                    <Trans>This can also delete their base prices in those Stores.</Trans>
                </>
            }
            confirmLabel={<Trans>Unlist from Store</Trans>}
            icon={XCircleIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selectedRowIds,
                        storeIds,
                        status: 'NOT_LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Unlisted # product from selected Stores',
                other: 'Unlisted # products from selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const AssignFacetValuesToProductsBulkAction: BulkActionComponent<any> = ({
    selectedRowIds,
    table,
}) => {
    const { refetchPaginatedList } = usePaginatedList();
    const [dialogOpen, setDialogOpen] = useState(false);
    // The rows are those of the page's scope, such as the Store of the list's picker
    const scopedApi = useScopedApi();

    const handleSuccess = () => {
        refetchPaginatedList();
        table.resetRowSelection();
    };

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={['UpdateCatalog', 'UpdateProduct']}
                onClick={() => setDialogOpen(true)}
                label={<Trans>Edit facet values</Trans>}
                icon={TagIcon}
            />
            <AssignFacetValuesDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                entityIds={selectedRowIds}
                entityType="products"
                queryFn={variables => scopedApi.query(getProductsWithFacetValuesByIdsDocument, variables)}
                mutationFn={scopedApi.mutate(updateProductsDocument)}
                detailDocument={productDetailDocument}
                onSuccess={handleSuccess}
            />
        </>
    );
};

export const DuplicateProductsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    return (
        <DuplicateBulkAction
            entityType="Product"
            duplicatorCode="product-duplicator"
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            entityName="Product"
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

/**
 * Opens the price editor on the variants of the selected products, up to `MAX_SOURCE_IDS` products.
 * See `EditPricesBulkActionItem`.
 */
export const EditProductPricesBulkAction: BulkActionComponent<any> = ({ selectedRowIds }) => {
    // A readable name for the number in the message that translators see
    const max = MAX_SOURCE_IDS;
    return (
        <EditPricesBulkActionItem
            kind="products"
            ids={selectedRowIds}
            limitMessage={<Plural value={max} one="Select up to # product" other="Select up to # products" />}
        />
    );
};
