import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { AssortmentLabel } from '../../../common/market-setup/assortment-label.js';
import { useStoreFilter } from '../../../common/store-filter/use-store-filter.js';
import { StoreGroupsScope } from '../../../common/store-groups/store-groups-scope.js';
import { useStoreGroups } from '../../../common/store-groups/use-store-groups.js';
import { validateStoreListSearch } from '../../../common/store-search.js';

import { DeleteSalesChannelsBulkAction } from './components/sales-channel-bulk-actions.js';
import { salesChannelListQuery, salesChannelTotalsOfStoresDocument } from './sales-channels.graphql.js';

export const Route = createFileRoute('/_authenticated/_sales-channels/sales-channels')({
    component: SalesChannelListPage,
    // The Store by which the list is filtered
    validateSearch: validateStoreListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Sales Channels</Trans> }),
});

function SalesChannelListPage() {
    return (
        <StoreGroupsScope record="SalesChannel">
            <SalesChannelList />
        </StoreGroupsScope>
    );
}

function SalesChannelList() {
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const storeFilter = useStoreFilter();
    const storeGroups = useStoreGroups({
        loadTotals: async (storeIds, filter) => {
            const { stores } = await scopedApi.query(salesChannelTotalsOfStoresDocument, {
                stores: { filter: { id: { in: storeIds } }, take: storeIds.length },
                salesChannels: { filter, take: 1 },
            });
            return Object.fromEntries(
                stores.items.map(({ id, salesChannels }) => [id, salesChannels.totalItems]),
            );
        },
        renderTotal: salesChannels => (
            <Plural value={salesChannels} one="# Sales Channel" other="# Sales Channels" />
        ),
    });
    return (
        <ListPage
            pageId="sales-channel-list"
            title={<Trans>Sales Channels</Trans>}
            listQuery={salesChannelListQuery}
            route={Route}
            {...storeGroups.listProps}
            transformVariables={variables =>
                storeGroups.transformVariables(storeFilter.transformVariables(variables))
            }
            facetedFilters={storeFilter.facetedFilters}
            additionalColumns={storeFilter.additionalColumns}
            defaultVisibility={{
                code: true,
                token: true,
                isDefault: true,
                assortment: true,
                defaultMarket: true,
                ...storeFilter.defaultVisibility,
            }}
            searchPlaceholder={t`Search Sales Channels...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                ...storeGroups.customizeColumns,
                code: {
                    meta: { dependencies: ['storeId'] },
                    // The record's page works in the Store of the record
                    cell: ({ row }) => (
                        <DetailPageButton
                            id={row.original.id}
                            label={row.original.code}
                            search={{ store: row.original.storeId }}
                        />
                    ),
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
                <Button render={<Link to="./new" search={storeGroups.newRecordSearch} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Sales Channel</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
