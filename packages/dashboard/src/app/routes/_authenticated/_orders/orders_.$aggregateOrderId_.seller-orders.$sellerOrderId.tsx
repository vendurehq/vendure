import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';

import { OrderDetail, OrderDetailShared } from './components/order-detail-shared.js';
import { loadSellerOrder } from './utils/order-detail-loaders.js';
import { validateOrderSearch } from './utils/order-scope.js';
import { getSeller } from './utils/order-utils.js';

export const Route = createFileRoute(
    '/_authenticated/_orders/orders_/$aggregateOrderId_/seller-orders/$sellerOrderId',
)({
    component: SellerOrderDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId: 'seller-order-detail',
            blocks: [
                { column: 'main', blockId: 'order-table', content: 'table', rows: 3 },
                { column: 'main', blockId: 'payment-details', content: 'list', rows: 4, title: true },
                { column: 'main', blockId: 'fulfillment-details', content: 'list', rows: 4, title: true },
                { column: 'main', blockId: 'order-history', content: 'list', rows: 4, title: true },
                { column: 'side', blockId: 'customer', content: 'list', rows: 14, title: true },
                { column: 'side', blockId: 'tax-summary', content: 'list', rows: 2, title: true },
            ],
        },
    },
    validateSearch: validateOrderSearch,
    loaderDeps: ({ search }) => ({ store: search.store }),
    loader: ({ context, params, deps }) => loadSellerOrder(context, params, deps.store),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function SellerOrderDetailPage() {
    const params = Route.useParams();
    const { scope } = Route.useLoaderData();

    // The title is for screen readers only, so it holds text: the breadcrumbs
    // link back to the aggregate order.
    const titleSlot = (order: OrderDetail) => {
        const seller = getSeller(order);
        return (
            <>
                {order.code ?? ''} <Trans>Seller order</Trans>
                {seller ? ` ${seller.name}` : ''}
            </>
        );
    };

    return (
        <LocalScopeProvider scope={scope}>
            <OrderDetailShared
                pageId="seller-order-detail"
                orderId={params.sellerOrderId}
                titleSlot={titleSlot}
            />
        </LocalScopeProvider>
    );
}
