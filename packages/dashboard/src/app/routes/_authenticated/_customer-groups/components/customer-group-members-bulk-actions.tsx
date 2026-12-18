import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { UserMinus } from 'lucide-react';
import { toast } from 'sonner';

import { removeCustomersFromGroupDocument } from '../customer-groups.graphql.js';

/**
 * The group id is only known by the parent table, so the bulk action is built as a factory rather
 * than a plain component. Callers must memoize the result: `DataTableBulkActions` renders the
 * component by identity, so a fresh one each render would remount it and discard the confirmation
 * dialog's open state mid-interaction.
 */
export function createRemoveFromGroupBulkAction(customerGroupId: string): BulkActionComponent<any> {
    return function RemoveFromGroupBulkAction({ selection, selectedRowIds, table }) {
        const { refetchPaginatedList } = usePaginatedList();
        const { t } = useLingui();
        const count = selectedRowIds.length;
        const scopedApi = useScopedApi();

        const { mutate, isPending } = useMutation({
            mutationFn: scopedApi.mutate(removeCustomersFromGroupDocument),
            onSuccess: () => {
                // `plural` from @lingui/core/macro is used (not useLingui's `t`) because this is a
                // non-JSX message: it compiles to an i18n._() call against the same global instance
                // the I18nProvider activates. Do NOT nest t`...` inside the arms — that breaks extraction.
                toast.success(
                    plural(count, {
                        one: `Removed ${count} customer from group`,
                        other: `Removed ${count} customers from group`,
                    }),
                );
                refetchPaginatedList();
                table.resetRowSelection();
            },
            onError: error => {
                toast.error(t`Failed to remove customers from group`, {
                    description: error.message,
                });
            },
        });

        return (
            <DataTableBulkActionItem
                requiresPermission={['UpdateCustomerGroup']}
                onClick={() =>
                    mutate({
                        customerGroupId,
                        customerIds: selectedRowIds,
                    })
                }
                disabled={isPending}
                label={<Trans>Remove from group</Trans>}
                confirmationTitle={
                    <Plural
                        value={count}
                        one={`Remove ${count} customer from this group?`}
                        other={`Remove ${count} customers from this group?`}
                    />
                }
                confirmationText={
                    <Trans>The customers stay in the shop. Only the group membership is removed.</Trans>
                }
                confirmLabel={<Trans>Remove from group</Trans>}
                icon={UserMinus}
                variant="destructive"
            />
        );
    };
}
