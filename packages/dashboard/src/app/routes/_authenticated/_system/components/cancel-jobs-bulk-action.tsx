import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { plural } from '@lingui/core/macro';
import { Plural } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { toast } from 'sonner';
import { cancelJobDocument } from '../job-queue.graphql.js';
import { countCancelJobResults } from '../utils/cancel-job-results.js';

export const CancelJobsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refetchPaginatedList } = usePaginatedList();

    const cancellableJobs: Array<{ id: string }> = selection.filter(
        job => job.state === 'RUNNING' || job.state === 'PENDING',
    );
    const cancellableCount = cancellableJobs.length;

    const { mutate, isPending } = useMutation({
        mutationFn: async () => {
            const results = await Promise.allSettled(
                cancellableJobs.map(job => api.mutate(cancelJobDocument, { jobId: job.id })),
            );
            return countCancelJobResults(results);
        },
        onSuccess: ({ cancelled, settled, unconfirmed }) => {
            // `plural` from @lingui/core/macro is used (not useLingui's `t`) because this is a
            // non-JSX message: it compiles to an i18n._() call against the same global instance
            // the I18nProvider activates. Do NOT nest t`...` inside the arms — that breaks extraction.
            if (cancelled > 0) {
                toast.success(
                    plural(cancelled, {
                        one: `Successfully cancelled ${cancelled} job`,
                        other: `Successfully cancelled ${cancelled} jobs`,
                    }),
                );
            }
            if (settled > 0) {
                toast.info(
                    plural(settled, {
                        one: `${settled} job had already finished, so it was not cancelled`,
                        other: `${settled} jobs had already finished, so they were not cancelled`,
                    }),
                );
            }
            if (unconfirmed > 0) {
                toast.error(
                    plural(unconfirmed, {
                        one: `Could not confirm whether ${unconfirmed} job was cancelled`,
                        other: `Could not confirm whether ${unconfirmed} jobs were cancelled`,
                    }),
                );
            }

            refetchPaginatedList();
            table.resetRowSelection();
        },
    });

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
            confirmationText={
                <Plural
                    value={cancellableCount}
                    one={`Are you sure you want to cancel ${cancellableCount} job? This action cannot be undone.`}
                    other={`Are you sure you want to cancel ${cancellableCount} jobs? This action cannot be undone.`}
                />
            }
            icon={Ban}
            className="text-destructive"
        />
    );
};
