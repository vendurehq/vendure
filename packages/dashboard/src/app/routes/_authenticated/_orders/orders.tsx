import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { StorePickerDialog } from '@/vdb/components/shared/store-picker-dialog.js';
import {
    CustomerCell,
    OrderCodeCell,
    OrderMoneyCell,
    OrderStateCell,
} from '@/vdb/components/shared/table-cell/order-table-cell-components.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { NoOrdersIllustration } from '@/vdb/components/ui/illustrations.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeSellersDocument } from '@/vdb/graphql/scope.graphql.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { StorePicker } from '../../../common/settings-store/store-picker.js';
import { getStoreSearch, getStoreSearchScope } from '../../../common/store-search.js';

import { OrderSalesChannelLabel, OrderStoreLabel } from './components/order-list-cells.js';
import { useCreateDraftOrder } from './hooks/use-create-draft-order.js';
import { orderListDocument } from './orders.graphql.js';
import { validateOrderListSearch } from './utils/order-scope.js';
import { getShippingLineLabel, transformOrderListVariables } from './utils/order-utils.js';

export const Route = createFileRoute('/_authenticated/_orders/orders')({
    component: OrderListPage,
    // The Store the list shows, `all` for every Store, or the Dashboard's scope without one
    validateSearch: validateOrderListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Orders</Trans> }),
});

/** The order list works in the Store of its `store` search param, which its Store picker sets. */
function OrderListPage() {
    const { store } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
        <LocalScopeProvider
            scope={getStoreSearchScope(store)}
            onScopeChange={next =>
                navigate({
                    to: '.',
                    search: (prev: Record<string, unknown>) => ({
                        ...prev,
                        store: getStoreSearch(next),
                        page: undefined,
                    }),
                })
            }
        >
            <OrderList />
        </LocalScopeProvider>
    );
}

function OrderList() {
    const serverConfig = useServerConfig();
    const { scope, coverage, canUseGlobal, setScope } = useScope();
    const { hasPermissions } = usePermissions();
    const isSellerScope = scope?.kind === 'SELLER';
    const canFilterBySeller = !isSellerScope && hasPermissions(['ReadSeller']);
    const canReadSalesChannels = hasPermissions(['ReadSettings', 'ReadSalesChannel']);
    // An administrator of one Store has nothing to pick
    const canPickStore = coverage.global || coverage.storeIds.length > 1;
    const draftOrder = useCreateDraftOrder();
    const { t } = useLingui();
    const { getTranslatedFieldName } = useDynamicTranslations();
    return (
        <ListPage
            pageId="order-list"
            emptyStateIllustration={<NoOrdersIllustration />}
            title={<Trans>Orders</Trans>}
            searchPlaceholder={t`Search orders...`}
            onSearchTermChange={searchTerm => {
                return {
                    _or: [
                        {
                            code: {
                                contains: searchTerm,
                            },
                        },
                        {
                            customerLastName: {
                                contains: searchTerm,
                            },
                        },
                        {
                            transactionId: {
                                contains: searchTerm,
                            },
                        },
                    ],
                };
            }}
            defaultSort={[{ id: 'updatedAt', desc: true }]}
            listQuery={orderListDocument}
            route={Route}
            transformVariables={input => transformOrderListVariables(input, { isSellerScope })}
            setTableOptions={options => ({
                ...options,
                state: {
                    ...options.state,
                    columnVisibility: {
                        ...options.state?.columnVisibility,
                        ...(isSellerScope ? { seller: false } : {}),
                        ...(canReadSalesChannels ? {} : { salesChannelId: false }),
                    },
                },
            })}
            customizeColumns={{
                total: {
                    meta: { dependencies: ['currencyCode'], align: 'end' },
                    cell: OrderMoneyCell,
                },
                totalWithTax: {
                    meta: { dependencies: ['currencyCode'], align: 'end' },
                    cell: OrderMoneyCell,
                },
                state: {
                    cell: OrderStateCell,
                },
                // Both links open the order or customer in the order's Store, also with the Store column hidden
                code: {
                    meta: { dependencies: ['storeId'] },
                    cell: OrderCodeCell,
                },
                customer: {
                    meta: { dependencies: ['storeId'] },
                    cell: CustomerCell,
                },
                storeId: {
                    header: () => <Trans>Store</Trans>,
                    cell: ({ row }) =>
                        row.original.storeId ? <OrderStoreLabel storeId={row.original.storeId} /> : null,
                },
                market: {
                    header: () => <Trans>Market</Trans>,
                    cell: ({ row }) => row.original.market?.code,
                },
                // Its code is readable with the ReadSettings or ReadSalesChannel permission only
                salesChannelId: {
                    header: () => <Trans>Sales channel</Trans>,
                    enableHiding: canReadSalesChannels,
                    cell: ({ row }) =>
                        row.original.salesChannelId ? (
                            <OrderSalesChannelLabel salesChannelId={row.original.salesChannelId} />
                        ) : null,
                },
                seller: {
                    header: () => <Trans>Seller</Trans>,
                    cell: ({ row }) => {
                        const seller = row.original.seller;
                        return seller ? <Badge variant="outline">{seller.name}</Badge> : null;
                    },
                },
                shippingLines: {
                    header: () => <Trans>Shipping</Trans>,
                    cell: ({ row }) => {
                        const value = row.original.shippingLines;
                        return <div>{value?.map(getShippingLineLabel).join(', ')}</div>;
                    },
                },
            }}
            additionalColumns={{
                customerEmailAddress: {
                    header: () => getTranslatedFieldName('customerEmailAddress'),
                    meta: { dependencies: ['customer'] },
                    cell: ({ row }) => row.original.customer?.emailAddress,
                },
            }}
            defaultColumnOrder={['code', 'customer', 'storeId', 'state', 'totalWithTax', 'orderPlacedAt']}
            defaultVisibility={{
                id: false,
                customerEmailAddress: false,
                createdAt: false,
                // The pinned date columns would come before the code, so the list shows when
                // the order was placed after the totals instead.
                updatedAt: false,
                type: false,
                currencyCode: false,
                sellerId: false,
                market: false,
                salesChannelId: false,
            }}
            facetedFilters={{
                state: {
                    title: t`State`,
                    options:
                        serverConfig?.orderProcess.map(state => {
                            return {
                                label: state.name,
                                value: state.name,
                            };
                        }) ?? [],
                },
                ...(canFilterBySeller
                    ? {
                          seller: {
                              title: t`Seller`,
                              optionsFn: async () => {
                                  const { sellers } = await api.query(scopeSellersDocument, {
                                      options: { take: 100 },
                                  });
                                  return sellers.items.map(seller => ({
                                      label: seller.name,
                                      value: seller.id,
                                  }));
                              },
                          },
                      }
                    : {}),
            }}
        >
            {canPickStore ? (
                <ActionBarItem itemId="store-picker">
                    <StorePicker
                        value={scope?.kind === 'STORE' ? scope.storeId : undefined}
                        onChange={storeId => setScope({ kind: 'STORE', storeId })}
                        allStores={
                            canUseGlobal
                                ? {
                                      selected: scope?.kind === 'GLOBAL',
                                      onSelect: () => setScope({ kind: 'GLOBAL' }),
                                  }
                                : undefined
                        }
                    />
                </ActionBarItem>
            ) : null}
            <ActionBarItem itemId="create-draft-button">
                <Button onClick={draftOrder.create} disabled={draftOrder.isPending}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>Draft order</Trans>
                </Button>
                <StorePickerDialog
                    open={draftOrder.isPickingStore}
                    onOpenChange={draftOrder.setPickingStore}
                    title={<Trans>Choose a Store</Trans>}
                    description={
                        <Trans>
                            The draft order is created in this Store, with its products, prices and customers.
                        </Trans>
                    }
                    confirmLabel={<Trans>Create</Trans>}
                    isPending={draftOrder.isPending}
                    requiredPermissions={['CreateOrder']}
                    multiple={false}
                    onConfirm={([storeId]) => draftOrder.createInStore(storeId)}
                />
            </ActionBarItem>
        </ListPage>
    );
}
