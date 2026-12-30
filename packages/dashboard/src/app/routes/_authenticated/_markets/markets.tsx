import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { useStoreFilter } from '../../../common/store-filter/use-store-filter.js';
import { StoreGroupsScope } from '../../../common/store-groups/store-groups-scope.js';
import { useStoreGroups } from '../../../common/store-groups/use-store-groups.js';
import { validateStoreListSearch } from '../../../common/store-search.js';

import { DeleteMarketsBulkAction } from './components/market-bulk-actions.js';
import { marketListQuery, marketTotalsOfStoresDocument } from './markets.graphql.js';

export const Route = createFileRoute('/_authenticated/_markets/markets')({
    component: MarketListPage,
    // The Store by which the list is filtered
    validateSearch: validateStoreListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Markets</Trans> }),
});

function MarketListPage() {
    return (
        <StoreGroupsScope record="Market">
            <MarketList />
        </StoreGroupsScope>
    );
}

function MarketList() {
    const { t } = useLingui();
    const { formatLanguageName } = useLocalFormat();
    const scopedApi = useScopedApi();
    const storeFilter = useStoreFilter();
    const storeGroups = useStoreGroups({
        loadTotals: async (storeIds, filter) => {
            const { stores } = await scopedApi.query(marketTotalsOfStoresDocument, {
                stores: { filter: { id: { in: storeIds } }, take: storeIds.length },
                markets: { filter, take: 1 },
            });
            return Object.fromEntries(stores.items.map(({ id, markets }) => [id, markets.totalItems]));
        },
        renderTotal: markets => <Plural value={markets} one="# Market" other="# Markets" />,
    });
    return (
        <ListPage
            pageId="market-list"
            title={<Trans>Markets</Trans>}
            listQuery={marketListQuery}
            route={Route}
            {...storeGroups.listProps}
            transformVariables={variables =>
                storeGroups.transformVariables(storeFilter.transformVariables(variables))
            }
            facetedFilters={storeFilter.facetedFilters}
            additionalColumns={storeFilter.additionalColumns}
            defaultVisibility={{
                code: true,
                currencyCode: true,
                isDefault: true,
                pricesIncludeTax: true,
                defaultLanguageCode: false,
                availableLanguageCodes: false,
                taxCountryCode: false,
                defaultTaxZone: false,
                defaultShippingZone: false,
                ...storeFilter.defaultVisibility,
            }}
            searchPlaceholder={t`Search Markets...`}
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
                defaultLanguageCode: {
                    cell: ({ row }) => formatLanguageName(row.original.defaultLanguageCode),
                },
                defaultTaxZone: { cell: ({ row }) => row.original.defaultTaxZone?.name },
                defaultShippingZone: { cell: ({ row }) => row.original.defaultShippingZone?.name },
            }}
            bulkActions={[{ component: DeleteMarketsBulkAction }]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateSettings', 'CreateMarket']}>
                <Button render={<Link to="./new" search={storeGroups.newRecordSearch} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Market</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
