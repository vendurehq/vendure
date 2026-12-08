import { PauseIcon, PlayIcon, StoreIcon, TagIcon, XCircleIcon } from 'lucide-react';
import { useState } from 'react';

import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { ListInStoreBulkAction } from '@/vdb/components/shared/list-in-store-bulk-action.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { setProductsStoreListingDocument } from '@/vdb/graphql/store-listings.graphql.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { DuplicateBulkAction } from '../../../../common/duplicate-bulk-action.js';
import {
    deleteProductsDocument,
    getProductsWithFacetValuesByIdsDocument,
    productDetailDocument,
    updateProductsDocument,
} from '../products.graphql.js';
import { AssignFacetValuesDialog } from './assign-facet-values-dialog.js';

export const DeleteProductsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    return (
        <DeleteBulkAction
            mutationDocument={deleteProductsDocument}
            entityName="products"
            requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
            selection={selection}
            table={table}
        />
    );
};

export const ListProductsInStoreBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    const count = selection.length;
    return (
        <ListInStoreBulkAction
            selection={selection}
            table={table}
            label={<Trans>List in Store…</Trans>}
            dialogTitle={<Trans>List products in Store</Trans>}
            dialogDescription={
                <Trans>Select one or more Stores to list {count} selected products in.</Trans>
            }
            confirmLabel={<Trans>List in Store</Trans>}
            icon={StoreIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selection.map(s => s.id),
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={t`Listed ${count} products in selected Stores`}
        />
    );
};

export const PauseProductsInStoreBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    const count = selection.length;
    return (
        <ListInStoreBulkAction
            selection={selection}
            table={table}
            label={<Trans>Pause in Store…</Trans>}
            dialogTitle={<Trans>Pause products in Store</Trans>}
            dialogDescription={
                <Trans>Select one or more Stores to pause {count} selected products in.</Trans>
            }
            confirmLabel={<Trans>Pause in Store</Trans>}
            icon={PauseIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selection.map(s => s.id),
                        storeIds,
                        status: 'PAUSED',
                    },
                })
            }
            successMessage={t`Paused ${count} products in selected Stores`}
        />
    );
};

export const ResumeProductsInStoreBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    const count = selection.length;
    return (
        <ListInStoreBulkAction
            selection={selection}
            table={table}
            label={<Trans>Resume in Store…</Trans>}
            dialogTitle={<Trans>Resume products in Store</Trans>}
            dialogDescription={
                <Trans>Select one or more Stores to resume {count} selected products in.</Trans>
            }
            confirmLabel={<Trans>Resume in Store</Trans>}
            icon={PlayIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selection.map(s => s.id),
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={t`Resumed ${count} products in selected Stores`}
        />
    );
};

export const UnlistProductsFromStoreBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    const count = selection.length;
    return (
        <ListInStoreBulkAction
            selection={selection}
            table={table}
            label={<Trans>Unlist from Store…</Trans>}
            dialogTitle={<Trans>Unlist products from Store</Trans>}
            dialogDescription={
                <Trans>Select one or more Stores to unlist {count} selected products from.</Trans>
            }
            confirmLabel={<Trans>Unlist from Store</Trans>}
            icon={XCircleIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            mutationFn={storeIds =>
                api.mutate(setProductsStoreListingDocument, {
                    input: {
                        productIds: selection.map(s => s.id),
                        storeIds,
                        status: 'NOT_LISTED',
                    },
                })
            }
            successMessage={t`Unlisted ${count} products from selected Stores`}
        />
    );
};

export const AssignFacetValuesToProductsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refetchPaginatedList } = usePaginatedList();
    const [dialogOpen, setDialogOpen] = useState(false);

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
                closeOnClick={false}
            />
            <AssignFacetValuesDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                entityIds={selection.map(s => s.id)}
                entityType="products"
                queryFn={variables => api.query(getProductsWithFacetValuesByIdsDocument, variables)}
                mutationFn={api.mutate(updateProductsDocument)}
                detailDocument={productDetailDocument}
                onSuccess={handleSuccess}
            />
        </>
    );
};

export const DuplicateProductsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    return (
        <DuplicateBulkAction
            entityType="Product"
            duplicatorCode="product-duplicator"
            requiredPermissions={['UpdateCatalog', 'UpdateProduct']}
            entityName="Product"
            selection={selection}
            table={table}
        />
    );
};
