import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { validateSettingsPageSearch } from '../../../common/store-search.js';
import { SettingsPageStoreLabel } from '../../../common/store-settings-page/settings-page-store-label.js';
import { SettingsPageStorePicker } from '../../../common/store-settings-page/settings-page-store-picker.js';
import { SettingsPageStoreScope } from '../../../common/store-settings-page/settings-page-store-scope.js';
import { SettingsPageStore } from '../../../common/store-settings-page/settings-page-store.js';

import { DeleteMarketsBulkAction } from './components/market-bulk-actions.js';
import { marketListQuery } from './markets.graphql.js';

export const Route = createFileRoute('/_authenticated/_markets/markets')({
    component: MarketListPage,
    // The Store whose items an administrator of all Stores lists
    validateSearch: validateSettingsPageSearch,
    loader: () => ({ breadcrumb: () => <Trans>Markets</Trans> }),
});

function MarketListPage() {
    const search = Route.useSearch();
    return (
        <SettingsPageStoreScope record="Market" pickedStoreId={search.store}>
            {settingsPageStore => <MarketList settingsPageStore={settingsPageStore} />}
        </SettingsPageStoreScope>
    );
}

// The server lists the Markets of the active Store, or for an administrator of all Stores those
// of the Store picked on the page
function MarketList({ settingsPageStore }: Readonly<{ settingsPageStore: SettingsPageStore }>) {
    const { t } = useLingui();
    const { storeId } = settingsPageStore;
    const { formatLanguageName } = useLocalFormat();
    if (!settingsPageStore.ready) {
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
            searchPlaceholder={t`Search Markets...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                code: {
                    // The Store keeps the record's page in the scope of this list
                    cell: ({ row }) => (
                        <DetailPageButton
                            id={row.original.id}
                            label={row.original.code}
                            search={storeId ? { store: storeId } : undefined}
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
            {settingsPageStore.needsStore ? (
                <ActionBarItem itemId="store-picker">
                    <SettingsPageStorePicker value={storeId} />
                </ActionBarItem>
            ) : settingsPageStore.storeId ? (
                <ActionBarItem itemId="store-label">
                    <SettingsPageStoreLabel storeId={settingsPageStore.storeId} withHeading />
                </ActionBarItem>
            ) : null}
            <ActionBarItem itemId="create-button" requiresPermission={['CreateSettings', 'CreateMarket']}>
                <Button render={<Link to="./new" search={{ store: storeId }} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Market</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
