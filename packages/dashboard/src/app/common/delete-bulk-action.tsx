import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { getMutationName } from '@/vdb/framework/document-introspection/get-document-structure.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TrashIcon } from 'lucide-react';
import { ReactNode } from 'react';
import { toast } from 'sonner';

interface DeleteBulkActionProps {
    /** The GraphQL mutation document to execute */
    mutationDocument: any;
    /** The translated list heading, e.g. "Products" */
    entityName: string;
    /** What else the deletion changes. The confirm shows it before "This cannot be undone." */
    description?: ReactNode;
    /** The required permissions for this action */
    requiredPermissions: string[];
    /** Optional callback for additional cleanup after successful deletion */
    onSuccess?: () => void;
    /** Optional query keys to invalidate after successful deletion */
    invalidateQueries?: string[];
    /** The selected items the table has loaded, used to name a single item */
    selection: any[];
    /**
     * The id of every selected item, also items on other pages. The action deletes
     * these. Defaults to the ids of `selection`.
     */
    selectedRowIds?: string[];
    /** The table instance */
    table: any;
    /**
     * Set when the mutation deletes one entity, taking `id` and returning one DeletionResponse,
     * for entities which have no mutation deleting several. It is sent once per selected item.
     */
    deletesOne?: boolean;
}

/**
 * A reusable delete bulk action component that can be used across all bulk action files.
 *
 * This component handles the common pattern of deleting multiple entities:
 * - Executes the provided GraphQL mutation
 * - Shows success/error toasts with localized messages
 * - Refetches the paginated list
 * - Resets table selection
 * - Optionally invalidates additional queries
 * - Optionally calls additional success callbacks
 *
 * @example
 * ```tsx
 * // Basic usage
 * export const DeleteProductsBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
 *     const { t } = useLingui();
 *     return (
 *         <DeleteBulkAction
 *             mutationDocument={deleteProductsDocument}
 *             entityName={t`Products`}
 *             requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
 *             selection={selection}
 *             selectedRowIds={selectedRowIds}
 *             table={table}
 *         />
 *     );
 * };
 *
 * // With additional cleanup
 * export const DeleteCollectionsBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
 *     const { t } = useLingui();
 *     return (
 *         <DeleteBulkAction
 *             mutationDocument={deleteCollectionsDocument}
 *             entityName={t`Collections`}
 *             requiredPermissions={['DeleteCatalog', 'DeleteCollection']}
 *             invalidateQueries={['childCollections']}
 *             onSuccess={() => {
 *                 // Additional cleanup logic
 *             }}
 *             selection={selection}
 *             selectedRowIds={selectedRowIds}
 *             table={table}
 *         />
 *     );
 * };
 * ```
 */
export function DeleteBulkAction({
    mutationDocument,
    entityName,
    description,
    requiredPermissions,
    onSuccess,
    invalidateQueries = [],
    selection,
    selectedRowIds,
    table,
    deletesOne = false,
}: Readonly<DeleteBulkActionProps>) {
    const ids: string[] = selectedRowIds ?? selection.map(s => s.id);
    const count = ids.length;
    // A single item is named in the confirm, when the table has it loaded.
    const singleName: string | undefined =
        count === 1 ? selection.find(s => s.id === ids[0])?.name : undefined;
    const { refetchPaginatedList } = usePaginatedList();
    const { t } = useLingui();
    const queryClient = useQueryClient();
    // On a page with a scope of its own, such as the customer pools' global one, delete there
    const scopedApi = useScopedApi();

    const mutationResultFieldName = getMutationName(mutationDocument);
    const { mutate } = useMutation({
        mutationFn: deletesOne
            ? async ({ ids }: { ids: string[] }) => {
                  const results = [];
                  for (const id of ids) {
                      const result: any = await scopedApi.mutate(mutationDocument, { id });
                      results.push(result[mutationResultFieldName]);
                  }
                  return { [mutationResultFieldName]: results };
              }
            : scopedApi.mutate(mutationDocument),
        onSuccess: (result: any) => {
            let deleted = 0;
            let failed = 0;
            const errors: string[] = [];
            // A result can be DELETED with a message, such as a customer removed from one Store only
            const notices = new Set<string>();

            const deleteResults = result[mutationResultFieldName];

            for (const item of deleteResults) {
                if (item.result === 'DELETED') {
                    deleted++;
                    if (item.message) {
                        notices.add(item.message);
                    }
                } else {
                    failed++;
                    if (item.message) {
                        errors.push(item.message);
                    }
                }
            }

            if (0 < deleted) {
                toast.success(t`${entityName}: Deleted (${deleted})`, {
                    description: notices.size ? [...notices].join(', ') : undefined,
                });
            }
            if (0 < failed) {
                const allErrors = errors.join(', ');
                const errorMessage =
                    errors.length > 0
                        ? t`${entityName}: Failed to delete (${failed}): ${allErrors}`
                        : t`${entityName}: Failed to delete (${failed})`;
                toast.error(errorMessage);
            }

            refetchPaginatedList();
            table.resetRowSelection();

            // Invalidate additional queries if specified
            invalidateQueries.forEach(queryKey => {
                queryClient.invalidateQueries({ queryKey: [queryKey] });
            });

            // Call additional success callback if provided
            onSuccess?.();
        },
        onError: error => {
            toast.error(t`${entityName}: Failed to delete (${count})`, {
                description: getUserFacingErrorMessage(error),
            });
        },
    });

    return (
        <DataTableBulkActionItem
            requiresPermission={requiredPermissions}
            onClick={() => mutate({ ids })}
            label={<Trans>Delete</Trans>}
            variant="destructive"
            confirmationTitle={
                singleName ? (
                    <Trans>Delete "{singleName}"?</Trans>
                ) : (
                    <Trans>
                        {entityName}: Delete selection ({count})?
                    </Trans>
                )
            }
            confirmationText={
                <>
                    {description && <>{description} </>}
                    <Trans>This cannot be undone.</Trans>
                </>
            }
            confirmLabel={<Trans>Delete</Trans>}
            icon={TrashIcon}
        />
    );
}
