import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { toast } from 'sonner';

import { cancelJobDocument } from '../job-queue.graphql.js';

export const CancelJobsBulkAction: BulkActionComponent<any> = ({ selection, missingRowIds, table }) => {
    const { refetchPaginatedList } = usePaginatedList();

    const cancellableJobs = selection.filter(job => job.state === 'RUNNING' || job.state === 'PENDING');
    const cancellableCount = cancellableJobs.length;

    const { mutate, isPending } = useMutation({
        mutationFn: async () => {
            const results = await Promise.allSettled(
                cancellableJobs.map(job => api.mutate(cancelJobDocument, { jobId: job.id })),
            );

            const fulfilled = results.filter(r => r.status === 'fulfilled').length;
            const rejected = results.filter(r => r.status === 'rejected').length;

            return { fulfilled, rejected };
        },
        onSuccess: ({ fulfilled, rejected }) => {
            // `plural` from @lingui/core/macro is used (not useLingui's `t`) because this is a
            // non-JSX message: it compiles to an i18n._() call against the same global instance
            // the I18nProvider activates. Do NOT nest t`...` inside the arms — that breaks extraction.
            if (fulfilled > 0) {
                toast.success(
                    plural(fulfilled, {
                        one: `Successfully cancelled ${fulfilled} job`,
                        other: `Successfully cancelled ${fulfilled} jobs`,
                    }),
                );
            }
            if (rejected > 0) {
                toast.error(
                    plural(rejected, {
                        one: `Failed to cancel ${rejected} job`,
                        other: `Failed to cancel ${rejected} jobs`,
                    }),
                );
            }

            refetchPaginatedList();
            table.resetRowSelection();
        },
    });

    // Whether a job can be cancelled depends on its state, which rows on other
    // pages do not have loaded.
    if (missingRowIds.length > 0) {
        return (
            <DataTableBulkActionItem
                requiresPermission={['DeleteSettings', 'DeleteSystem']}
                onClick={() => undefined}
                disabled
                disabledReason={<Trans>Go to the pages of all selected jobs first</Trans>}
                label={<Trans>Cancel jobs</Trans>}
                icon={Ban}
                variant="destructive"
            />
        );
    }

    if (cancellableCount === 0) {
        return null;
    }

    return (
        <DataTableBulkActionItem
            requiresPermission={['DeleteSettings', 'DeleteSystem']}
            onClick={() => mutate()}
            disabled={isPending}
            label={
                <Plural
                    value={cancellableCount}
                    one={`Cancel ${cancellableCount} job`}
                    other={`Cancel ${cancellableCount} jobs`}
                />
            }
            confirmationTitle={
                <Plural
                    value={cancellableCount}
                    one={`Cancel ${cancellableCount} job?`}
                    other={`Cancel ${cancellableCount} jobs?`}
                />
            }
            confirmationText={<Trans>This cannot be undone.</Trans>}
            confirmLabel={<Trans>Cancel jobs</Trans>}
            icon={Ban}
            variant="destructive"
        />
    );
};
