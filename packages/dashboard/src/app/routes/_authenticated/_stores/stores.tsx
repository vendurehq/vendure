import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { LoadingState } from '@/vdb/components/ui/state-views.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreListHeaders } from '@/vdb/hooks/use-store-list-headers.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, Navigate, useRouterState } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { DeleteStoresBulkAction } from './components/store-bulk-actions.js';
import { useStoreList } from './hooks/use-store-list.js';
import { storeListQuery, storeListWithSalesChannelQuery } from './stores.graphql.js';
import { soleStoreId } from './utils/store-entry.js';

export const Route = createFileRoute('/_authenticated/_stores/stores')({
    component: StoreListPage,
    validateSearch: (search: Record<string, unknown>): { list?: boolean } => ({
        ...search,
        list: search.list === true ? true : undefined,
    }),
    loader: () => ({ breadcrumb: () => <Trans>Stores</Trans> }),
});

function StoreListPage() {
    const { scope, stores, isLoading } = useScope();
    const { settings, settingsReady } = useUserSettings();
    const { permissionsLoaded, hasPermissions } = usePermissions();
    // The router moves `location` as soon as a navigation starts, while this page is still
    // mounted. Deciding on it would mount the list during the redirect, and the list would
    // replace the redirect when it records its default search. Decide on the resolved location
    // instead, and only once it is this page: it is not set before the first load ends, and right
    // after a client navigation here it is still the previous page.
    const ordinaryEntry = useRouterState({
        select: ({ resolvedLocation: entry }) =>
            entry && /\/stores\/?$/.test(entry.pathname) ? !entry.searchStr && !entry.hash : undefined,
    });
    const headers = useStoreListHeaders();
    const filters = settings.tableSettings?.['store-list']?.columnFilters;
    const ready = settingsReady && permissionsLoaded && !isLoading && !stores.isLoading;
    const candidate =
        ready && ordinaryEntry && !filters?.length && hasPermissions(['ReadStore'])
            ? soleStoreId(stores, scope)
            : undefined;

    // Confirm the scope switcher's cached total before ListPage records its
    // defaults or the user starts a search.
    const check = useQuery({
        queryKey: ['soleStore', headers, candidate],
        queryFn: () => api.query(scopeStoreOptionsDocument, { options: { take: 2 } }, headers),
        enabled: !!candidate,
        placeholderData: undefined,
        refetchOnMount: 'always',
        retry: false,
    });
    if (ordinaryEntry === undefined || (ordinaryEntry && !ready)) {
        return <LoadingState rows={2} />;
    }
    if (candidate) {
        if (check.isPending || check.fetchStatus !== 'idle') {
            return <LoadingState rows={2} />;
        }
        if (check.isSuccess && soleStoreId(check.data.stores, scope) === candidate) {
            return <Navigate to="/stores/$id" params={{ id: candidate }} replace />;
        }
    }
    return <Stores />;
}

function Stores() {
    const { t } = useLingui();
    const { formatLanguageName } = useLocalFormat();
    const { canCreate, transformVariables } = useStoreList();
    const { hasPermissions } = usePermissions();
    const { scope } = useScope();
    // In the All Stores scope this needs a global role, so it holds in every listed Store.
    // Elsewhere the list has the active Store only.
    const canReadSalesChannels = hasPermissions(['ReadSettings', 'ReadSalesChannel']);
    // Typed as the list with `defaultSalesChannel`, whose column is enabled only with that list.
    const listQuery = (
        canReadSalesChannels ? storeListWithSalesChannelQuery : storeListQuery
    ) as typeof storeListWithSalesChannelQuery;
    return (
        <ListPage
            pageId="store-list"
            title={<Trans>Stores</Trans>}
            listQuery={listQuery}
            route={Route}
            transformVariables={transformVariables}
            transformQueryKey={key => [...key, scope, canReadSalesChannels]}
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
                            label={<StoreCodeLabel code={row.original.code} />}
                        />
                    ),
                },
                pool: { cell: ({ row }) => row.original.pool.code },
                defaultMarket: {
                    cell: ({ row }) =>
                        `${row.original.defaultMarket.code} (${row.original.defaultMarket.currencyCode})`,
                },
                defaultSalesChannel: {
                    meta: { disabled: !canReadSalesChannels },
                    // Rows of the other list stay on screen while the permission changes
                    cell: ({ row }) => row.original.defaultSalesChannel?.code,
                },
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
