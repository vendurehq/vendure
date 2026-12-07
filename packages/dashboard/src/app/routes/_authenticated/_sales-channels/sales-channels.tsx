import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { AssortmentLabel } from './components/assortment-label.js';
import { DeleteSalesChannelsBulkAction } from './components/sales-channel-bulk-actions.js';
import { salesChannelListQuery } from './sales-channels.graphql.js';

export const Route = createFileRoute('/_authenticated/_sales-channels/sales-channels')({
    component: SalesChannelListPage,
    loader: () => ({ breadcrumb: () => <Trans>Sales channels</Trans> }),
});

// The server lists the SalesChannels of the active Store
function SalesChannelListPage() {
    const { t } = useLingui();
    return (
        <ListPage
            pageId="sales-channel-list"
            title={<Trans>Sales channels</Trans>}
            listQuery={salesChannelListQuery}
            route={Route}
            defaultVisibility={{
                code: true,
                token: true,
                isDefault: true,
                assortment: true,
                defaultMarket: true,
                storeId: false,
            }}
            searchPlaceholder={t`Search sales channels...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                code: {
                    cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.code} />,
                },
                assortment: { cell: ({ row }) => <AssortmentLabel assortment={row.original.assortment} /> },
                defaultMarket: { cell: ({ row }) => row.original.defaultMarket?.code },
            }}
            bulkActions={[{ component: DeleteSalesChannelsBulkAction }]}
        >
            <ActionBarItem
                itemId="create-button"
                requiresPermission={['CreateSettings', 'CreateSalesChannel']}
            >
                <Button render={<Link to="./new" />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Sales Channel</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
