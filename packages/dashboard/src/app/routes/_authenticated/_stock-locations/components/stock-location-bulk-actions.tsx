import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { ListInStoreBulkAction } from '@/vdb/components/shared/list-in-store-bulk-action.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import {
    assignStockLocationsToStoresDocument,
    removeStockLocationsFromStoresDocument,
} from '@/vdb/graphql/store-listings.graphql.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { StoreIcon, TrashIcon, XCircleIcon } from 'lucide-react';
import { useState } from 'react';

import { DeleteStockLocationsDialog } from './delete-stock-locations-dialog.js';

export const DeleteStockLocationsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refetchPaginatedList } = usePaginatedList();
    const [dialogOpen, setDialogOpen] = useState(false);

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={['DeleteStockLocation']}
                onClick={() => setDialogOpen(true)}
                label={<Trans>Delete</Trans>}
                icon={TrashIcon}
                className="text-destructive"
                // Keep the dropdown open so opening the dialog in the same tick doesn't race with
                // the menu unmounting (which would prevent the dialog from mounting).
                closeOnClick={false}
            />
            <DeleteStockLocationsDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                selection={selection}
                onSuccess={() => {
                    refetchPaginatedList();
                    table.resetRowSelection();
                }}
            />
        </>
    );
};

export const AssignStockLocationsToStoresBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    const count = selection.length;
    return (
        <ListInStoreBulkAction
            selection={selection}
            table={table}
            label={<Trans>Assign to Stores…</Trans>}
            dialogTitle={<Trans>Assign stock locations to Stores</Trans>}
            dialogDescription={
                <Trans>Select one or more Stores to assign {count} selected stock locations to.</Trans>
            }
            confirmLabel={<Trans>Assign to Stores</Trans>}
            icon={StoreIcon}
            requiredPermissions={['UpdateStockLocation']}
            mutationFn={storeIds =>
                api.mutate(assignStockLocationsToStoresDocument, {
                    input: {
                        stockLocationIds: selection.map(s => s.id),
                        storeIds,
                    },
                })
            }
            successMessage={t`Assigned ${count} stock locations to selected Stores`}
        />
    );
};

export const RemoveStockLocationsFromStoresBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    const count = selection.length;
    return (
        <ListInStoreBulkAction
            selection={selection}
            table={table}
            label={<Trans>Remove from Stores…</Trans>}
            dialogTitle={<Trans>Remove stock locations from Stores</Trans>}
            dialogDescription={
                <Trans>Select one or more Stores to remove {count} selected stock locations from.</Trans>
            }
            confirmLabel={<Trans>Remove from Stores</Trans>}
            icon={XCircleIcon}
            requiredPermissions={['DeleteStockLocation']}
            mutationFn={storeIds =>
                api.mutate(removeStockLocationsFromStoresDocument, {
                    input: {
                        stockLocationIds: selection.map(s => s.id),
                        storeIds,
                    },
                })
            }
            successMessage={t`Removed ${count} stock locations from selected Stores`}
        />
    );
};
