import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { AssortmentLabel } from '../../../common/market-setup/assortment-label.js';
import { validateSettingsPageSearch } from '../../../common/store-search.js';
import { SettingsPageStoreLabel } from '../../../common/store-settings-page/settings-page-store-label.js';
import { SettingsPageStorePicker } from '../../../common/store-settings-page/settings-page-store-picker.js';
import { SettingsPageStoreScope } from '../../../common/store-settings-page/settings-page-store-scope.js';
import { SettingsPageStore } from '../../../common/store-settings-page/settings-page-store.js';

import { DeleteSalesChannelsBulkAction } from './components/sales-channel-bulk-actions.js';
import { salesChannelListQuery } from './sales-channels.graphql.js';

export const Route = createFileRoute('/_authenticated/_sales-channels/sales-channels')({
    component: SalesChannelListPage,
    // The Store whose items an administrator of all Stores lists
    validateSearch: validateSettingsPageSearch,
    loader: () => ({ breadcrumb: () => <Trans>Sales Channels</Trans> }),
});

function SalesChannelListPage() {
    const search = Route.useSearch();
    return (
        <SettingsPageStoreScope record="SalesChannel" pickedStoreId={search.store}>
            {settingsPageStore => <SalesChannelList settingsPageStore={settingsPageStore} />}
        </SettingsPageStoreScope>
    );
}

// The server lists the SalesChannels of the active Store, or for an administrator of all Stores
// those of the Store picked on the page
function SalesChannelList({ settingsPageStore }: Readonly<{ settingsPageStore: SettingsPageStore }>) {
    const { t } = useLingui();
    const { storeId } = settingsPageStore;
    if (!settingsPageStore.ready) {
        return null;
    }
    return (
        <ListPage
            pageId="sales-channel-list"
            title={<Trans>Sales Channels</Trans>}
            listQuery={salesChannelListQuery}
            route={Route}
            transformVariables={variables => ({ ...variables, storeId })}
            transformQueryKey={queryKey => [...queryKey, storeId]}
            defaultVisibility={{
                code: true,
                token: true,
                isDefault: true,
                assortment: true,
                defaultMarket: true,
                storeId: false,
            }}
            searchPlaceholder={t`Search Sales Channels...`}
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
                assortment: { cell: ({ row }) => <AssortmentLabel assortment={row.original.assortment} /> },
                defaultMarket: { cell: ({ row }) => row.original.defaultMarket?.code },
            }}
            bulkActions={[{ component: DeleteSalesChannelsBulkAction }]}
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
            <ActionBarItem
                itemId="create-button"
                requiresPermission={['CreateSettings', 'CreateSalesChannel']}
            >
                <Button render={<Link to="./new" search={{ store: storeId }} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Sales Channel</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
