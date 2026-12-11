import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { useSettingsStore, validateStoreIdSearch } from '../../../common/settings-store/settings-store.js';
import { StorePicker } from '../../../common/settings-store/store-picker.js';

import { DeleteMarketsBulkAction } from './components/market-bulk-actions.js';
import { marketListQuery } from './markets.graphql.js';

export const Route = createFileRoute('/_authenticated/_markets/markets')({
    component: MarketListPage,
    // The Store whose items are listed in the All Stores scope
    validateSearch: validateStoreIdSearch,
    loader: () => ({ breadcrumb: () => <Trans>Markets</Trans> }),
});

// The server lists the Markets of the active Store, or in the All Stores scope those of
// the Store picked on the page
function MarketListPage() {
    const { t } = useLingui();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const settingsStore = useSettingsStore(search.storeId);
    const { storeId } = settingsStore;
    const { formatLanguageName } = useLocalFormat();
    if (!settingsStore.ready) {
        return null;
    }
    return (
        <ListPage
            pageId="market-list"
            title={<Trans>Markets</Trans>}
            listQuery={marketListQuery}
            route={Route}
            transformVariables={variables => ({ ...variables, storeId })}
            transformQueryKey={queryKey => [...queryKey, storeId]}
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
                storeId: false,
            }}
            searchPlaceholder={t`Search markets...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                code: {
                    cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.code} />,
                },
                defaultLanguageCode: {
                    cell: ({ row }) => formatLanguageName(row.original.defaultLanguageCode),
                },
                defaultTaxZone: { cell: ({ row }) => row.original.defaultTaxZone?.name },
                defaultShippingZone: { cell: ({ row }) => row.original.defaultShippingZone?.name },
            }}
            bulkActions={[{ component: DeleteMarketsBulkAction }]}
        >
            {settingsStore.needsStore ? (
                <ActionBarItem itemId="store-picker">
                    <StorePicker
                        value={storeId}
                        onChange={id =>
                            navigate({
                                to: '.',
                                search: (prev: Record<string, unknown>) => ({
                                    ...prev,
                                    storeId: id,
                                    page: undefined,
                                }),
                            })
                        }
                    />
                </ActionBarItem>
            ) : null}
            <ActionBarItem itemId="create-button" requiresPermission={['CreateSettings', 'CreateMarket']}>
                <Button render={<Link to="./new" search={{ storeId }} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Market</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
