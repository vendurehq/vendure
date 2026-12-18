import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { DeleteCustomerPoolsBulkAction } from './components/customer-pool-bulk-actions.js';
import { CustomerPoolsGlobalScope } from './components/customer-pools-global-scope.js';
import { customerPoolListQuery } from './customer-pools.graphql.js';

export const Route = createFileRoute('/_authenticated/_customer-pools/customer-pools')({
    component: () => (
        <CustomerPoolsGlobalScope>
            <CustomerPoolListPage />
        </CustomerPoolsGlobalScope>
    ),
    loader: () => ({ breadcrumb: () => <Trans>Customer pools</Trans> }),
});

function CustomerPoolListPage() {
    const { t } = useLingui();
    return (
        <ListPage
            pageId="customer-pool-list"
            title={<Trans>Customer pools</Trans>}
            listQuery={customerPoolListQuery}
            route={Route}
            defaultVisibility={{ code: true }}
            searchPlaceholder={t`Search customer pools...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                code: {
                    cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.code} />,
                },
            }}
            bulkActions={[{ component: DeleteCustomerPoolsBulkAction }]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateCustomerPool']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Customer Pool</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
