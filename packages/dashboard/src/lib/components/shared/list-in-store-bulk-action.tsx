import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { StorePickerDialog } from '@/vdb/components/shared/store-picker-dialog.js';
import { useListInStoreBulkAction } from '@/vdb/hooks/use-store-listings.js';
import { type LucideIcon, StoreIcon } from 'lucide-react';

/**
 * @description
 * Props for {@link ListInStoreBulkAction}.
 *
 * @docsCategory components
 * @docsPage ListInStoreBulkAction
 * @since 4.0.0
 */
export interface ListInStoreBulkActionProps {
    table: any;
    label: React.ReactNode;
    dialogTitle: React.ReactNode;
    dialogDescription?: React.ReactNode;
    confirmLabel: React.ReactNode;
    icon?: LucideIcon;
    requiredPermissions: string[];
    mutationFn: (storeIds: string[]) => Promise<unknown>;
    successMessage: string;
    errorMessage?: string;
    onSuccess?: () => void;
}

/**
 * @description
 * Bulk action item that opens a paged {@link StorePickerDialog} and runs a Store-keyed listing or
 * assignment mutation for the selected rows. Hidden when the active administrator covers no Stores.
 *
 * @docsCategory components
 * @docsPage ListInStoreBulkAction
 * @since 4.0.0
 */
export function ListInStoreBulkAction({
    table,
    label,
    dialogTitle,
    dialogDescription,
    confirmLabel,
    icon = StoreIcon,
    requiredPermissions,
    mutationFn,
    successMessage,
    errorMessage,
    onSuccess,
}: Readonly<ListInStoreBulkActionProps>) {
    const state = useListInStoreBulkAction({
        table,
        mutationFn,
        successMessage,
        errorMessage,
        onSuccess,
    });

    if (!state.isVisible) {
        return null;
    }

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={requiredPermissions}
                onClick={() => state.setDialogOpen(true)}
                label={label}
                icon={icon}
                closeOnClick={false}
            />
            <StorePickerDialog
                open={state.dialogOpen}
                onOpenChange={state.setDialogOpen}
                title={dialogTitle}
                description={dialogDescription}
                confirmLabel={confirmLabel}
                isPending={state.isPending}
                requiredPermissions={requiredPermissions}
                onConfirm={storeIds => state.confirm(storeIds)}
            />
        </>
    );
}
