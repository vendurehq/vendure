import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { duplicateEntityDocument } from '@/vdb/graphql/common-operations.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { ConfigurableOperationInput } from '@vendure/common/lib/generated-types';
import { CopyIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { DuplicateEntityDialog } from './duplicate-entity-dialog.js';

interface DuplicateBulkActionProps {
    entityType: 'Product' | 'Collection' | 'Facet' | 'Promotion';
    duplicatorCode: string;
    requiredPermissions: string[];
    entityName: string;
    onSuccess?: () => void;
    selection: any[];
    /**
     * The id of every selected item, also items on other pages. The action
     * duplicates these. Defaults to the ids of `selection`.
     */
    selectedRowIds?: string[];
    table: any;
}

export function DuplicateBulkAction({
    entityType,
    duplicatorCode,
    requiredPermissions,
    entityName,
    onSuccess,
    selection,
    selectedRowIds,
    table,
}: Readonly<DuplicateBulkActionProps>) {
    // Rows on other pages are not loaded: they are duplicated by id, and named by id.
    const loadedById = new Map(selection.map(item => [String(item.id), item]));
    const entities: Array<{ id: string; name?: string }> = (
        selectedRowIds ?? selection.map(item => String(item.id))
    ).map(id => loadedById.get(id) ?? { id });
    const { refetchPaginatedList } = usePaginatedList();
    const { t } = useLingui();
    const [isDuplicating, setIsDuplicating] = useState(false);
    const [dialogOpen, setDialogOpen] = useState(false);

    // The rows are those of the page's scope, such as the Store of the list's picker
    const scopedApi = useScopedApi();
    const { mutateAsync } = useMutation({
        mutationFn: scopedApi.mutate(duplicateEntityDocument),
    });

    const handleStartDuplication = () => {
        if (isDuplicating) return;
        setDialogOpen(true);
    };

    const handleConfirmDuplication = async (duplicatorInput: ConfigurableOperationInput) => {
        if (isDuplicating) return;

        setIsDuplicating(true);
        // One loading toast shows the progress, and the first result toast replaces it.
        const progressMessage = (progress: { completed: number; total: number }) =>
            t`Duplicating... (${progress.completed}/${progress.total})`;
        const progressToastId = toast.loading(progressMessage({ completed: 0, total: entities.length }));
        let progressToastReplaced = false;
        const replaceProgressToast = () => {
            if (progressToastReplaced) {
                return {};
            }
            progressToastReplaced = true;
            return { id: progressToastId };
        };

        const results = {
            success: 0,
            failed: 0,
            errors: [] as string[],
        };

        try {
            // Process entities sequentially to avoid overwhelming the server
            for (let i = 0; i < entities.length; i++) {
                const entity = entities[i];

                try {
                    const result = await mutateAsync({
                        input: {
                            entityName: entityType,
                            entityId: entity.id,
                            duplicatorInput,
                        },
                    });

                    if ('newEntityId' in result.duplicateEntity) {
                        results.success++;
                    } else {
                        results.failed++;
                        const errorMsg =
                            result.duplicateEntity.message ||
                            result.duplicateEntity.duplicationError ||
                            'Unknown error';
                        results.errors.push(`${entityName} ${entity.name || entity.id}: ${errorMsg}`);
                    }
                } catch (error) {
                    results.failed++;
                    results.errors.push(
                        `${entityName} ${entity.name || entity.id}: ${error instanceof Error ? error.message : 'Unknown error'}`,
                    );
                }

                toast.loading(progressMessage({ completed: i + 1, total: entities.length }), {
                    id: progressToastId,
                });
            }

            // Show results
            if (results.success > 0) {
                const count = results.success;
                toast.success(t`Successfully duplicated ${count} ${entityName}`, replaceProgressToast());
            }
            if (results.failed > 0) {
                const errorMessage =
                    results.errors.length > 3
                        ? `${results.errors.slice(0, 3).join(', ')}... and ${results.errors.length - 3} more`
                        : results.errors.join(', ');
                toast.error(
                    `Failed to duplicate ${results.failed} ${entityName.toLowerCase()}s: ${errorMessage}`,
                    replaceProgressToast(),
                );
            }

            if (results.success > 0) {
                refetchPaginatedList();
                table.resetRowSelection();
                onSuccess?.();
            }
        } finally {
            if (!progressToastReplaced) {
                toast.dismiss(progressToastId);
            }
            setIsDuplicating(false);
        }
    };

    return (
        <>
            <DataTableBulkActionItem
                requiresPermission={requiredPermissions}
                onClick={handleStartDuplication}
                label={<Trans>Duplicate</Trans>}
                icon={CopyIcon}
            />
            <DuplicateEntityDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                entityType={entityType}
                entityName={entityName}
                entities={entities}
                duplicatorCode={duplicatorCode}
                onConfirm={handleConfirmDuplication}
            />
        </>
    );
}
