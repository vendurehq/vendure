import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { OrderStateLabel } from '@/vdb/components/shared/table-cell/order-table-cell-components.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';

import { sellerOrdersDocument } from '../orders.graphql.js';
import { useOrderSearch } from '../utils/order-scope.js';
import { getSeller } from '../utils/order-utils.js';

export interface SellerOrdersCardProps {
    orderId: string;
}

export function SellerOrdersCard({ orderId }: Readonly<SellerOrdersCardProps>) {
    const scopedApi = useScopedApi();
    const orderSearch = useOrderSearch();
    const { formatCurrency } = useLocalFormat();
    const { data, isLoading, error } = useQuery({
        queryKey: ['seller-orders', orderId],
        queryFn: () => scopedApi.query(sellerOrdersDocument, { orderId }),
    });

    if (isLoading) {
        return (
            <div className="space-y-2">
                {Array.from({ length: 2 }).map((_, i) => (
                    <Skeleton key={i} className="h-16" />
                ))}
            </div>
        );
    }

    if (error || !data?.order?.sellerOrders?.length) {
        return null;
    }

    return (
        <div className="flex flex-col gap-4 divide-y">
            {data.order.sellerOrders.map(sellerOrder => {
                const seller = getSeller(sellerOrder);

                return (
                    <div key={sellerOrder.id} className="p-3 -mx-3 pb-6 transition-colors">
                        <div className="flex justify-between items-center">
                            <DetailPageButton
                                label={sellerOrder.code}
                                href={`/orders/${orderId}/seller-orders/${sellerOrder.id}`}
                                search={orderSearch}
                            />
                            <div className="text-sm font-medium">
                                {formatCurrency(sellerOrder.totalWithTax, sellerOrder.currencyCode)}
                            </div>
                        </div>
                        <div className="flex justify-between mt-1">
                            <div className="flex gap-2">
                                {seller && <Badge variant="default">{seller.name}</Badge>}
                            </div>
                            <OrderStateLabel state={sellerOrder.state} />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
