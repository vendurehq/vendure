import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { SettingsStoreLabel } from '../../../common/settings-store/settings-store-label.js';
import { SettingsStoreScope } from '../../../common/settings-store/settings-store-scope.js';
import { SettingsStore, validateStoreIdSearch } from '../../../common/settings-store/settings-store.js';
import { StorePicker } from '../../../common/settings-store/store-picker.js';

import { AssortmentLabel } from './components/assortment-label.js';
import { DeleteSalesChannelsBulkAction } from './components/sales-channel-bulk-actions.js';
import { salesChannelListQuery } from './sales-channels.graphql.js';

export const Route = createFileRoute('/_authenticated/_sales-channels/sales-channels')({
    component: SalesChannelListPage,
    // The Store whose items an administrator of all Stores lists
    validateSearch: validateStoreIdSearch,
    loader: () => ({ breadcrumb: () => <Trans>Sales channels</Trans> }),
});

function SalesChannelListPage() {
    const search = Route.useSearch();
    return (
        <SettingsStoreScope record="SalesChannel" pickedStoreId={search.storeId}>
            {settingsStore => <SalesChannelList settingsStore={settingsStore} />}
        </SettingsStoreScope>
    );
}

// The server lists the SalesChannels of the active Store, or for an administrator of all Stores
// those of the Store picked on the page
function SalesChannelList({ settingsStore }: Readonly<{ settingsStore: SettingsStore }>) {
    const { t } = useLingui();
    const navigate = Route.useNavigate();
    const { storeId } = settingsStore;
    if (!settingsStore.ready) {
        return null;
    }
    return (
        <ListPage
            pageId="sales-channel-list"
            title={<Trans>Sales channels</Trans>}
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
            searchPlaceholder={t`Search sales channels...`}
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
                assortment: { cell: ({ row }) => <AssortmentLabel assortment={row.original.assortment} /> },
                defaultMarket: { cell: ({ row }) => row.original.defaultMarket?.code },
            }}
            bulkActions={[{ component: DeleteSalesChannelsBulkAction }]}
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
            <ActionBarItem
                itemId="create-button"
                requiresPermission={['CreateSettings', 'CreateSalesChannel']}
            >
                <Button render={<Link to="./new" search={{ storeId }} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Sales Channel</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
