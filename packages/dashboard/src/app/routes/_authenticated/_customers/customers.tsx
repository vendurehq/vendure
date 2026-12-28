import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { NoCustomersIllustration } from '@/vdb/components/ui/illustrations.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { DeleteCustomersBulkAction } from './components/customer-bulk-actions.js';
import { CustomerPoolCell, CustomerPoolHeader } from './components/customer-pool-badge.js';
import { CustomerStatusBadge } from './components/customer-status-badge.js';
import { customerListDocument } from './customers.graphql.js';

export const Route = createFileRoute('/_authenticated/_customers/customers')({
    component: CustomerListPage,
    loader: () => ({ breadcrumb: () => <Trans>Customers</Trans> }),
});

function CustomerListPage() {
    const { t } = useLingui();
    // With several customer pools, one email address can belong to several Customers, so the
    // pool of each one is shown.
    const hasSeveralCustomerPools = (useServerConfig()?.customerPoolCount ?? 1) > 1;
    return (
        <ListPage
            title={<Trans>Customers</Trans>}
            pageId="customer-list"
            emptyStateIllustration={<NoCustomersIllustration />}
            listQuery={customerListDocument}
            searchPlaceholder={t`Search customers...`}
            onSearchTermChange={searchTerm => {
                return searchTerm
                    ? {
                          _or: [
                              { lastName: { contains: searchTerm } },
                              { emailAddress: { contains: searchTerm } },
                              { phoneNumber: { contains: searchTerm } },
                          ],
                      }
                    : {};
            }}
            route={Route}
            // Users search for names, email addresses and phone numbers, so not in the URL
            restoreOnBack={{ searchInUrl: false }}
            customizeColumns={{
                emailAddress: {
                    meta: { width: '15rem' },
                },
                user: {
                    header: () => <Trans>Status</Trans>,
                    meta: { width: '7rem', contentInset: 'status-badge' },
                    cell: ({ row }) => {
                        const value = row.original.user;
                        return <CustomerStatusBadge user={value} reveal="row" />;
                    },
                },
                pool: {
                    header: CustomerPoolHeader,
                    cell: CustomerPoolCell,
                },
                groups: {
                    cell: ({ row }) => {
                        return (
                            <div className="flex flex-wrap gap-1">
                                {row.original.groups?.map(g => (
                                    <Badge variant="default" key={g.id} className="max-w-full">
                                        <span className="truncate">{g.name}</span>
                                    </Badge>
                                ))}
                            </div>
                        );
                    },
                },
            }}
            additionalColumns={{
                name: {
                    id: 'name',
                    meta: {
                        dependencies: ['id', 'firstName', 'lastName', 'emailAddress'],
                    },
                    header: () => <Trans>Name</Trans>,
                    cell: ({ row }) => {
                        return (
                            <DetailPageButton id={row.original.id} label={getCustomerName(row.original)} />
                        );
                    },
                },
            }}
            defaultColumnOrder={['name', 'emailAddress', 'user', 'createdAt']}
            defaultVisibility={{
                name: true,
                emailAddress: true,
                user: true,
                pool: hasSeveralCustomerPools,
            }}
            bulkActions={[
                {
                    component: DeleteCustomersBulkAction,
                },
            ]}
            emptyStateAction={
                <PermissionGuard requires={['CreateCustomer']}>
                    <Button render={<Link to="./new" />}>
                        <PlusIcon />
                        <Trans>Create your first customer</Trans>
                    </Button>
                </PermissionGuard>
            }
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateCustomer']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon />
                    <Trans>New Customer</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
