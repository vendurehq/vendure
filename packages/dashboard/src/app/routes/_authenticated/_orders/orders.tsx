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
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { scopeSellersDocument } from '@/vdb/graphql/scope.graphql.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { createDraftOrderDocument, orderListDocument } from './orders.graphql.js';
import { getShippingLineLabel, transformOrderListVariables } from './utils/order-utils.js';

export const Route = createFileRoute('/_authenticated/_orders/orders')({
    component: OrderListPage,
    loader: () => ({ breadcrumb: () => <Trans>Orders</Trans> }),
});

function OrderListPage() {
    const serverConfig = useServerConfig();
    const { scope } = useScope();
    const { hasPermissions } = usePermissions();
    const isSellerScope = scope?.kind === 'SELLER';
    const canFilterBySeller = !isSellerScope && hasPermissions(['ReadSeller']);
    const navigate = useNavigate();
    const { t } = useLingui();
    const { getTranslatedFieldName } = useDynamicTranslations();
    const { mutate: createDraftOrder } = useMutation({
        mutationFn: api.mutate(createDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof createDraftOrderDocument>) => {
            navigate({ to: '/orders/draft/$id', params: { id: result.createDraftOrder.id } });
        },
    });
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
                code: {
                    cell: OrderCodeCell,
                },
                customer: {
                    cell: CustomerCell,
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
            defaultColumnOrder={['code', 'customer', 'state', 'totalWithTax', 'orderPlacedAt']}
            defaultVisibility={{
                id: false,
                customerEmailAddress: false,
                createdAt: false,
                // The pinned date columns would come before the code, so the list shows when
                // the order was placed after the totals instead.
                updatedAt: false,
                orderPlacedAt: true,
                type: false,
                currencyCode: false,
                sellerId: false,
                seller: true,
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
            <ActionBarItem itemId="create-draft-button">
                <Button onClick={() => createDraftOrder({})}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>Draft order</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
