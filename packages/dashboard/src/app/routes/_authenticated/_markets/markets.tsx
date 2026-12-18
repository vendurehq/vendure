import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { SettingsStoreLabel } from '../../../common/settings-store/settings-store-label.js';
import { SettingsStoreScope } from '../../../common/settings-store/settings-store-scope.js';
import { SettingsStore, validateStoreIdSearch } from '../../../common/settings-store/settings-store.js';
import { StorePicker } from '../../../common/settings-store/store-picker.js';

import { DeleteMarketsBulkAction } from './components/market-bulk-actions.js';
import { marketListQuery } from './markets.graphql.js';

export const Route = createFileRoute('/_authenticated/_markets/markets')({
    component: MarketListPage,
    // The Store whose items an administrator of all Stores lists
    validateSearch: validateStoreIdSearch,
    loader: () => ({ breadcrumb: () => <Trans>Markets</Trans> }),
});

function MarketListPage() {
    const search = Route.useSearch();
    return (
        <SettingsStoreScope record="Market" pickedStoreId={search.storeId}>
            {settingsStore => <MarketList settingsStore={settingsStore} />}
        </SettingsStoreScope>
    );
}

// The server lists the Markets of the active Store, or for an administrator of all Stores those
// of the Store picked on the page
function MarketList({ settingsStore }: Readonly<{ settingsStore: SettingsStore }>) {
    const { t } = useLingui();
    const navigate = Route.useNavigate();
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
                    // The Store keeps the record's page in the scope of this list
                    cell: ({ row }) => (
                        <DetailPageButton
                            id={row.original.id}
                            label={row.original.code}
                            search={storeId ? { storeId } : undefined}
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
            {settingsStore.needsStore ? (
                <ActionBarItem itemId="store-picker" showOnMobile>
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
            ) : settingsStore.storeId ? (
                <ActionBarItem itemId="store-label" showOnMobile>
                    <SettingsStoreLabel storeId={settingsStore.storeId} withHeading />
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
