import { ChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { DeleteStoresBulkAction } from './components/store-bulk-actions.js';
import { useStoreList } from './hooks/use-store-list.js';
import { storeListQuery } from './stores.graphql.js';

export const Route = createFileRoute('/_authenticated/_stores/stores')({
    component: StoreListPage,
    loader: () => ({ breadcrumb: () => <Trans>Stores</Trans> }),
});

function StoreListPage() {
    const { t } = useLingui();
    const { formatLanguageName } = useLocalFormat();
    const { canCreate, transformVariables } = useStoreList();
    return (
        <ListPage
            pageId="store-list"
            title={<Trans>Stores</Trans>}
            listQuery={storeListQuery}
            route={Route}
            transformVariables={transformVariables}
            defaultVisibility={{
                code: true,
                pool: true,
                globalCatalog: true,
                defaultMarket: true,
                defaultSalesChannel: false,
                trackInventory: false,
                outOfStockThreshold: false,
            }}
            searchPlaceholder={t`Search stores...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                code: {
                    cell: ({ row }) => (
                        <DetailPageButton
                            id={row.original.id}
                            label={<ChannelCodeLabel code={row.original.code} />}
                        />
                    ),
                },
                pool: { cell: ({ row }) => row.original.pool.code },
                defaultMarket: {
                    cell: ({ row }) =>
                        `${row.original.defaultMarket.code} (${row.original.defaultMarket.currencyCode})`,
                },
                defaultSalesChannel: { cell: ({ row }) => row.original.defaultSalesChannel.code },
                defaultLanguageCode: {
                    cell: ({ row }) => formatLanguageName(row.original.defaultLanguageCode),
                },
            }}
            bulkActions={[{ component: DeleteStoresBulkAction }]}
        >
            {canCreate ? (
                <ActionBarItem itemId="create-button" requiresPermission={['CreateStore']}>
                    <Button render={<Link to="./new" />}>
                        <PlusIcon className="mr-2 h-4 w-4" />
                        <Trans>New Store</Trans>
                    </Button>
                </ActionBarItem>
            ) : null}
        </ListPage>
    );
}
