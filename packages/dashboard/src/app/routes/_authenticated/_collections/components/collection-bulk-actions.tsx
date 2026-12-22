import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { ListInStoreBulkAction } from '@/vdb/components/shared/list-in-store-bulk-action.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { setCollectionsStoreListingDocument } from '@/vdb/graphql/store-listings.graphql.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { EyeOffIcon, FolderTree, StoreIcon } from 'lucide-react';
import { useState } from 'react';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { DuplicateBulkAction } from '../../../../common/duplicate-bulk-action.js';
import { deleteCollectionsDocument } from '../collections.graphql.js';

import { MoveCollectionsDialog } from './move-collections-dialog.js';

export const ListCollectionsInStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const queryClient = useQueryClient();
    const count = selectedRowIds.length;

    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>List in Store…</Trans>}
            dialogTitle={<Trans>List collections in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to list{' '}
                    <Plural value={count} one="# selected collection" other="# selected collections" /> in.
                </Trans>
            }
            confirmLabel={<Trans>List in Store</Trans>}
            icon={StoreIcon}
            requiredPermissions={['UpdateCatalog', 'UpdateCollection']}
            mutationFn={storeIds =>
                api.mutate(setCollectionsStoreListingDocument, {
                    input: {
                        collectionIds: selectedRowIds,
                        storeIds,
                        status: 'LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Listed # collection in selected Stores',
                other: 'Listed # collections in selected Stores',
            })}
            onSuccess={() => {
                void queryClient.invalidateQueries({ queryKey: ['childCollections'] });
            }}
        />
    );
};

export const HideCollectionsInStoreBulkAction: BulkActionComponent<any> = ({ selectedRowIds, table }) => {
    const queryClient = useQueryClient();
    const count = selectedRowIds.length;

    return (
        <ListInStoreBulkAction
            table={table}
            label={<Trans>Hide in Store…</Trans>}
            dialogTitle={<Trans>Hide collections in Store</Trans>}
            dialogDescription={
                <Trans>
                    Select one or more Stores to hide{' '}
                    <Plural value={count} one="# selected collection" other="# selected collections" /> from.
                </Trans>
            }
            confirmLabel={<Trans>Hide in Store</Trans>}
            icon={EyeOffIcon}
            requiredPermissions={['DeleteCatalog', 'DeleteCollection']}
            mutationFn={storeIds =>
                api.mutate(setCollectionsStoreListingDocument, {
                    input: {
                        collectionIds: selectedRowIds,
                        storeIds,
                        status: 'NOT_LISTED',
                    },
                })
            }
            successMessage={plural(count, {
                one: 'Hid # collection from selected Stores',
                other: 'Hid # collections from selected Stores',
            })}
            onSuccess={() => {
                void queryClient.invalidateQueries({ queryKey: ['childCollections'] });
            }}
        />
    );
};

export const DuplicateCollectionsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const queryClient = useQueryClient();
    return (
        <DuplicateBulkAction
            entityType="Collection"
            duplicatorCode="collection-duplicator"
            requiredPermissions={['UpdateCatalog', 'UpdateCollection']}
            entityName="Collection"
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
            onSuccess={() => {
                queryClient.invalidateQueries({ queryKey: ['childCollections'] });
            }}
        />
    );
};

export const DeleteCollectionsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    return (
        <DeleteBulkAction
            mutationDocument={deleteCollectionsDocument}
            entityName="collections"
            requiredPermissions={['DeleteCatalog', 'DeleteCollection']}
            invalidateQueries={['childCollections']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

export const MoveCollectionsBulkAction: BulkActionComponent<any> = ({ selection, missingRowIds, table }) => {
    const [dialogOpen, setDialogOpen] = useState(false);
    const { refetchPaginatedList } = usePaginatedList();

    const handleSuccess = () => {
        refetchPaginatedList();
        table.resetRowSelection();
    };

    const handleResetExpanded = () => {
        const refreshChildCaches = (table.options.meta as { refreshChildCaches: () => void })
            ?.refreshChildCaches;
        if (refreshChildCaches) {
            refreshChildCaches();
        }
    };

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={['UpdateCatalog', 'UpdateCollection']}
                onClick={() => setDialogOpen(true)}
                label={<Trans>Move</Trans>}
                icon={FolderTree}
                // Moving needs each collection's data, which rows on other pages do not have loaded.
                disabled={missingRowIds.length > 0}
                disabledReason={<Trans>Go to the pages of all selected collections first</Trans>}
            />
            <MoveCollectionsDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                collectionsToMove={selection}
                onSuccess={handleSuccess}
                onResetExpanded={handleResetExpanded}
            />
        </>
    );
};
