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
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { OrderSalesChannelLabel, OrderStoreCell } from '../../../common/orders/order-list-cells.js';
import { StoreSearchFilterScope } from '../../../common/store-filter/store-filter-scope.js';
import { useStoreFilter } from '../../../common/store-filter/use-store-filter.js';
import { validateStoreListSearch } from '../../../common/store-search.js';

import { useCreateDraftOrder } from './hooks/use-create-draft-order.js';
import { orderListDocument } from './orders.graphql.js';
import { getShippingLineLabel, transformOrderListVariables } from './utils/order-utils.js';

export const Route = createFileRoute('/_authenticated/_orders/orders')({
    component: OrderListPage,
    // The Store the list shows, `all` for every Store, or the Dashboard's scope without one
    validateSearch: validateStoreListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Orders</Trans> }),
});

/** The order list works in the Store of its `store` search param, which its Store filter sets. */
function OrderListPage() {
    return (
        <StoreSearchFilterScope>
            <OrderList />
        </StoreSearchFilterScope>
    );
}

function OrderList() {
    const serverConfig = useServerConfig();
    const { scope, sellers } = useScope();
    const { hasPermissions } = usePermissions();
    const isSellerScope = scope?.kind === 'SELLER';
    const storeFilter = useStoreFilter();
    const severalStores = useStoreCount() > 1;
    // In a list of one Store's orders, the column says the same in every row
    const showStoreColumn = isSellerScope || (severalStores && scope?.kind !== 'STORE');
    const canReadSellers = hasPermissions(['ReadSeller']);
    const canFilterBySeller = !isSellerScope && canReadSellers;
    // The server always has one Seller of its own. Without another one, no order has a Seller.
    const hasNoSellers = canReadSellers && sellers.totalItems < 2;
    const showSellerColumn = !isSellerScope && !hasNoSellers;
    const canReadSalesChannels = hasPermissions(['ReadSettings', 'ReadSalesChannel']);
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
            // Users search for names, email addresses, phone numbers and transaction ids, so not in the URL
            restoreOnBack={{ searchInUrl: false }}
            transformVariables={input =>
                transformOrderListVariables(storeFilter.transformVariables(input), { isSellerScope })
            }
            setTableOptions={options => ({
                ...options,
                state: {
                    ...options.state,
                    columnVisibility: {
                        ...options.state?.columnVisibility,
                        ...(showSellerColumn ? {} : { seller: false }),
                        ...(showStoreColumn ? {} : { storeId: false }),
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
                    meta: { width: '9rem', dependencies: ['market'] },
                    enableHiding: showStoreColumn,
                    // The Store filter picks a Store by its name. A Seller has no Store filter.
                    enableColumnFilter: isSellerScope,
                    cell: OrderStoreCell,
                },
                market: {
                    header: () => <Trans>Market</Trans>,
                    cell: ({ row }) => row.original.market?.code,
                },
                // Its code is readable with the ReadSettings or ReadSalesChannel permission only
                salesChannelId: {
                    header: () => <Trans>Sales Channel</Trans>,
                    enableHiding: canReadSalesChannels,
                    cell: ({ row }) =>
                        row.original.salesChannelId ? (
                            <OrderSalesChannelLabel salesChannelId={row.original.salesChannelId} />
                        ) : null,
                },
                seller: {
                    header: () => <Trans>Seller</Trans>,
                    enableHiding: showSellerColumn,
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
                ...storeFilter.additionalColumns,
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
                ...storeFilter.defaultVisibility,
            }}
            facetedFilters={{
                ...storeFilter.facetedFilters,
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
