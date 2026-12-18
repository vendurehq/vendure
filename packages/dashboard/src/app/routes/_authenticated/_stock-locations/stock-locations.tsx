import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { useNewRecordSearch } from '../../../common/owner/use-new-record-search.js';

import {
    AssignStockLocationsToStoresBulkAction,
    DeleteStockLocationsBulkAction,
    RemoveStockLocationsFromStoresBulkAction,
} from './components/stock-location-bulk-actions.js';
import { stockLocationListQuery } from './stock-locations.graphql.js';

export const Route = createFileRoute('/_authenticated/_stock-locations/stock-locations')({
    component: StockLocationListPage,
    loader: () => ({ breadcrumb: () => <Trans>Stock Locations</Trans> }),
});

function StockLocationListPage() {
    const owner = useOwnerColumn();
    const newRecordSearch = useNewRecordSearch();
    const { t } = useLingui();
    return (
        <ListPage
            pageId="stock-location-list"
            transformVariables={owner.transformVariables}
            facetedFilters={owner.facetedFilters}
            additionalColumns={owner.additionalColumns}
            title={<Trans>Stock Locations</Trans>}
            listQuery={stockLocationListQuery}
            route={Route}
            defaultVisibility={{
                name: true,
                description: true,
            }}
            customizeColumns={{
                ...owner.customizeColumns,
                name: {
                    cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.name} />,
                },
            }}
            searchPlaceholder={t`Search stock locations...`}
            onSearchTermChange={searchTerm => {
                return {
                    name: { contains: searchTerm },
                };
            }}
            bulkActions={[
                [
                    {
                        component: AssignStockLocationsToStoresBulkAction,
                        order: 100,
                    },
                    {
                        component: RemoveStockLocationsFromStoresBulkAction,
                        order: 200,
                    },
                ],
                [
                    {
                        component: DeleteStockLocationsBulkAction,
                    },
                ],
            ]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateStockLocation']}>
                <Button render={<Link to="./new" search={newRecordSearch} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Stock Location</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
