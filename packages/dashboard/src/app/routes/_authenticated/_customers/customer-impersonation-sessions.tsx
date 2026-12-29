import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { api } from '@/vdb/graphql/api.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { LogOutIcon } from 'lucide-react';
import { toast } from 'sonner';

import {
    customerImpersonationSessionListDocument,
    endCustomerImpersonationSessionDocument,
} from './customers.graphql.js';

export const Route = createFileRoute('/_authenticated/_customers/customer-impersonation-sessions')({
    component: CustomerImpersonationSessionListPage,
    loader: () => ({ breadcrumb: () => <Trans>Impersonation sessions</Trans> }),
});

/**
 * The sessions in which an administrator is logged in to the storefront as a customer.
 */
function CustomerImpersonationSessionListPage() {
    return (
        <ListPage
            title={<Trans>Impersonation sessions</Trans>}
            pageId="customer-impersonation-session-list"
            listQuery={customerImpersonationSessionListDocument}
            route={Route}
            customizeColumns={{
                customer: {
                    header: () => <Trans>Customer</Trans>,
                    cell: ({ row }) => {
                        const { customer } = row.original;
                        return (
                            <DetailPageButton
                                href={`/customers/${customer.id}`}
                                label={getCustomerName(customer)}
                            />
                        );
                    },
                },
                administrator: {
                    header: () => <Trans>Administrator</Trans>,
                    cell: ({ row }) => {
                        const { administrator } = row.original;
                        return `${administrator.firstName} ${administrator.lastName}`;
                    },
                },
                createdAt: {
                    header: () => <Trans>Started</Trans>,
                },
                expiresAt: {
                    header: () => <Trans>Expires</Trans>,
                },
            }}
            defaultColumnOrder={['customer', 'administrator', 'createdAt', 'expiresAt']}
            defaultVisibility={{
                customer: true,
                administrator: true,
                createdAt: true,
                expiresAt: true,
                updatedAt: false,
            }}
            defaultSort={[{ id: 'expiresAt', desc: false }]}
            bulkActions={[{ component: EndImpersonationSessionsBulkAction }]}
        />
    );
}

const EndImpersonationSessionsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refetchPaginatedList } = usePaginatedList();
    const { t } = useLingui();
    const { mutate } = useMutation({
        mutationFn: (ids: string[]) =>
            Promise.all(ids.map(id => api.mutate(endCustomerImpersonationSessionDocument, { id }))),
        onSuccess: (_, ids) => {
            toast.success(t`Ended ${ids.length} impersonation sessions`);
            refetchPaginatedList();
            table.resetRowSelection();
        },
        onError: err => {
            toast.error(t`Failed to end impersonation sessions`, {
                description: err instanceof Error ? err.message : t`Unknown error`,
            });
            refetchPaginatedList();
        },
    });
    return (
        <DataTableBulkActionItem
            requiresPermission={['ImpersonateCustomer']}
            onClick={() => mutate(selection.map(session => session.id))}
            label={<Trans>End session</Trans>}
            confirmationTitle={
                <Plural value={selection.length} one="End # session?" other="End # sessions?" />
            }
            confirmationText={
                <Trans>The storefront of each selected session is logged out at its next request.</Trans>
            }
            confirmLabel={<Plural value={selection.length} one="End session" other="End sessions" />}
            icon={LogOutIcon}
            className="text-destructive"
        />
    );
};
