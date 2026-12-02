import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { AssignToChannelBulkAction } from '@/vdb/components/shared/assign-to-channel-bulk-action.js';
import { RemoveFromChannelBulkAction } from '@/vdb/components/shared/remove-from-channel-bulk-action.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { TrashIcon } from 'lucide-react';
import { useState } from 'react';

import { DeleteStockLocationsDialog } from './delete-stock-locations-dialog.js';

import {
    assignStockLocationsToChannelDocument,
    removeStockLocationsFromChannelDocument,
} from '../stock-locations.graphql.js';

export const DeleteStockLocationsBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { refetchPaginatedList } = usePaginatedList();
    const [dialogOpen, setDialogOpen] = useState(false);

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={['DeleteStockLocation']}
                onClick={() => setDialogOpen(true)}
                label={<Trans>Delete</Trans>}
                icon={TrashIcon}
                variant="destructive"
            />
            <DeleteStockLocationsDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                selection={selectedRowIds.map(id => ({ id }))}
                onSuccess={() => {
                    refetchPaginatedList();
                    table.resetRowSelection();
                }}
            />
        </>
    );
};

export const AssignStockLocationsToChannelBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <AssignToChannelBulkAction
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
            entityType={t`stock locations`}
            mutationFn={api.mutate(assignStockLocationsToChannelDocument)}
            requiredPermissions={['UpdateStockLocation']}
            buildInput={(channelId: string) => ({
                stockLocationIds: selectedRowIds,
                channelId,
            })}
        />
    );
};

export const RemoveStockLocationsFromChannelBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { activeChannel } = useChannel();

    return (
        <RemoveFromChannelBulkAction
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
            entityType="stock locations"
            mutationFn={api.mutate(removeStockLocationsFromChannelDocument)}
            requiredPermissions={['UpdateStockLocation']}
            buildInput={() => ({
                stockLocationIds: selectedRowIds,
                channelId: activeChannel?.id,
            })}
        />
    );
};
