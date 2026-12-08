import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { StorePickerDialog } from '@/vdb/components/shared/store-picker-dialog.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { type LucideIcon, StoreIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

/**
 * @description
 * Props for {@link ListInStoreBulkAction}.
 *
 * @docsCategory components
 * @docsPage ListInStoreBulkAction
 * @since 4.0.0
 */
export interface ListInStoreBulkActionProps {
    selection: any[];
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
    selection,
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
    const { t } = useLingui();
    const { refetchPaginatedList } = usePaginatedList();
    const { canUseGlobal, coverage } = useScope();
    const [dialogOpen, setDialogOpen] = useState(false);

    const { mutate, isPending } = useMutation({
        mutationFn,
        onSuccess: () => {
            toast.success(successMessage);
            setDialogOpen(false);
            refetchPaginatedList();
            table.resetRowSelection();
            onSuccess?.();
        },
        onError: error => {
            toast.error(errorMessage ?? t`Failed to update Store listing: ${error.message}`);
        },
    });

    if (!canUseGlobal && coverage.storeIds.length === 0) {
        return null;
    }

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={requiredPermissions}
                onClick={() => setDialogOpen(true)}
                label={label}
                icon={icon}
                closeOnClick={false}
            />
            <StorePickerDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                title={dialogTitle}
                description={dialogDescription}
                confirmLabel={confirmLabel}
                isPending={isPending}
                onConfirm={storeIds => mutate(storeIds)}
            />
        </>
    );
}
