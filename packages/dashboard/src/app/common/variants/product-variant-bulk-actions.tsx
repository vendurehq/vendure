import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { ListInStoreBulkAction } from '@/vdb/components/shared/list-in-store-bulk-action.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { setProductVariantsStoreListingDocument } from '@/vdb/graphql/store-listings.graphql.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { PauseIcon, PlayIcon, StoreIcon, TagIcon, XCircleIcon } from 'lucide-react';
import { useState } from 'react';

import {
    deleteProductVariantsDocument,
    getProductVariantsWithFacetValuesByIdsDocument,
    productVariantDetailDocument,
    updateProductVariantsDocument,
} from '../../routes/_authenticated/_product-variants/product-variants.graphql.js';
import { DeleteBulkAction } from '../delete-bulk-action.js';
import { EditPricesBulkActionItem } from '../prices/edit-prices-bulk-action.js';
import { MAX_SOURCE_IDS } from '../prices/price-editor-search.js';

import { AssignFacetValuesDialog } from './assign-facet-values-dialog.js';
import { PURCHASABLE_VARIANT_IDS_QUERY_KEY } from './purchasable-filter.js';

function useInvalidateStoreListings() {
    const queryClient = useQueryClient();
    return () => {
        void queryClient.invalidateQueries({ queryKey: ['productStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: ['productVariantStoreListings'] });
        void queryClient.invalidateQueries({ queryKey: [PURCHASABLE_VARIANT_IDS_QUERY_KEY] });
    };
}

export const DeleteProductVariantsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteProductVariantsDocument}
            entityName={t`Product variants`}
            description={<Trans>The deletion applies to every Store.</Trans>}
            requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

export const ListProductVariantsInStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>List in Store…</Trans>}
            dialogTitle={<Trans>List variants in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to list{' '}
                    <Plural value={count} one="# selected variant" other="# selected variants" /> in.
                </Trans>
            }
            confirmLabel={<Trans>List in Store</Trans>}
            icon={StoreIcon}
            requiredPermissions={['UpdateCatalog']}
            mutationFn={storeIds =>
                api.mutate(setProductVariantsStoreListingDocument, {
                    input: {
                        productVariantIds: selectedRowIds,
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Listed # variant in selected Stores',
                other: 'Listed # variants in selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const PauseProductVariantsInStoreBulkAction: BulkActionComponent<any> = ({
    selectedRowIds,
    table,
}) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Pause in Store…</Trans>}
            dialogTitle={<Trans>Pause variants in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to pause{' '}
                    <Plural value={count} one="# selected variant" other="# selected variants" /> in.
                </Trans>
            }
            confirmLabel={<Trans>Pause in Store</Trans>}
            icon={PauseIcon}
            requiredPermissions={['UpdateCatalog']}
            mutationFn={storeIds =>
                api.mutate(setProductVariantsStoreListingDocument, {
                    input: {
                        productVariantIds: selectedRowIds,
                        storeIds,
                        status: 'PAUSED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Paused # variant in selected Stores',
                other: 'Paused # variants in selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const ResumeProductVariantsInStoreBulkAction: BulkActionComponent<any> = ({
    selectedRowIds,
    table,
}) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Resume in Store…</Trans>}
            dialogTitle={<Trans>Resume variants in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to resume{' '}
                    <Plural value={count} one="# selected variant" other="# selected variants" /> in.
                </Trans>
            }
            confirmLabel={<Trans>Resume in Store</Trans>}
            icon={PlayIcon}
            requiredPermissions={['UpdateCatalog']}
            mutationFn={storeIds =>
                api.mutate(setProductVariantsStoreListingDocument, {
                    input: {
                        productVariantIds: selectedRowIds,
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Resumed # variant in selected Stores',
                other: 'Resumed # variants in selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const UnlistProductVariantsFromStoreBulkAction: BulkActionComponent<any> = ({
    selectedRowIds,
    table,
}) => {
    const invalidateStoreListings = useInvalidateStoreListings();
    const count = selectedRowIds.length;
    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Unlist from Store…</Trans>}
            dialogTitle={<Trans>Unlist variants from Store</Trans>}
            dialogDescription={
                <>
                    <Trans>
                        Select one or more Stores to unlist{' '}
                        <Plural value={count} one="# selected variant" other="# selected variants" /> from.
                    </Trans>{' '}
                    <Trans>This can also delete their base prices in those Stores.</Trans>
                </>
            }
            confirmLabel={<Trans>Unlist from Store</Trans>}
            icon={XCircleIcon}
            requiredPermissions={['UpdateCatalog']}
            mutationFn={storeIds =>
                api.mutate(setProductVariantsStoreListingDocument, {
                    input: {
                        productVariantIds: selectedRowIds,
                        storeIds,
                        status: 'NOT_LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Unlisted # variant from selected Stores',
                other: 'Unlisted # variants from selected Stores',
            })}
            onSuccess={invalidateStoreListings}
        />
    );
};

export const AssignFacetValuesToProductVariantsBulkAction: BulkActionComponent<any> = ({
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
                entityType="variants"
                queryFn={variables =>
                    scopedApi.query(getProductVariantsWithFacetValuesByIdsDocument, variables)
                }
                mutationFn={scopedApi.mutate(updateProductVariantsDocument)}
                detailDocument={productVariantDetailDocument}
                onSuccess={handleSuccess}
            />
        </>
    );
};

/**
 * Opens the price editor on the selected variants, up to `MAX_SOURCE_IDS` variants.
 * See `EditPricesBulkActionItem`.
 */
export const EditProductVariantPricesBulkAction: BulkActionComponent<any> = ({ selectedRowIds }) => {
    // A readable name for the number in the message that translators see
    const max = MAX_SOURCE_IDS;
    return (
        <EditPricesBulkActionItem
            kind="variants"
            ids={selectedRowIds}
            limitMessage={<Plural value={max} one="Select up to # variant" other="Select up to # variants" />}
        />
    );
};
