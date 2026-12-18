import { extendDetailFormQuery } from '@/vdb/framework/document-extension/extend-detail-form-query.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { getDetailQueryOptions } from '@/vdb/framework/page/use-detail-page.js';
import { api } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { DashboardScope } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { redirect } from '@tanstack/react-router';

import { orderDetailDocument, orderScopeDocument } from '../orders.graphql.js';

import { getOrderReadScope, getOrderScope, loadOrderScope } from './order-scope.js';

type ScopeRequest = Awaited<ReturnType<typeof loadOrderScope>>;
type OrderScopeRead = NonNullable<ResultOf<typeof orderScopeDocument>['order']>;

/** The detail query of an order's page, as the page's `useDetailPage` sends it in the scope. */
function getOrderQueryOptions(id: string, pageId: string, scopeRequest: ScopeRequest) {
    const { extendedQuery } = extendDetailFormQuery(
        addCustomFields(orderDetailDocument, {
            includeNestedFragments: ['OrderLine', 'Fulfillment', 'OrderAddress'],
        }),
        pageId,
    );
    return getDetailQueryOptions(extendedQuery, { id }, {}, scopeRequest);
}

/**
 * Reads the order's state, Store and Market in the Store of the link, or in the Dashboard's scope
 * without one. The read is not cached, so that each load sends the page for the order's current
 * state.
 */
async function readOrderScope(context: any, id: string, store: string | undefined) {
    if (!id) {
        throw new Error('ID param is required');
    }
    const scopeRequest = await loadOrderScope(context, getOrderReadScope(store));
    const { order } = await api.query(orderScopeDocument, { id }, scopeRequest?.requestHeaders);
    return order ?? undefined;
}

async function readOrder(context: any, id: string, store: string | undefined): Promise<OrderScopeRead> {
    const order = await readOrderScope(context, id, store);
    if (!order) {
        throw new Error(`Order with the ID ${id} was not found`);
    }
    return order;
}

/**
 * Loads the page's detail query in the order's Store and Market, and returns that scope for the
 * page's `LocalScopeProvider`, whose `useDetailPage` then reads the same query.
 */
async function loadOrderPage(
    context: any,
    id: string,
    pageId: string,
    order: OrderScopeRead,
    store: string | undefined,
): Promise<DashboardScope | undefined> {
    const scope = getOrderScope(order, store);
    const scopeRequest = await loadOrderScope(context, scope);
    const result: ResultOf<typeof orderDetailDocument> = await context.queryClient.ensureQueryData(
        getOrderQueryOptions(id, pageId, scopeRequest),
    );
    if (!result.order) {
        throw new Error(`Order with the ID ${id} was not found`);
    }
    return scope;
}

/** The search params of the page a loader redirects to: the order is read in the same Store. */
function redirectSearch(store: string | undefined) {
    return store ? { store } : undefined;
}

export async function loadRegularOrder(context: any, params: { id: string }, store?: string) {
    const order = await readOrder(context, params.id, store);

    if (order.state === 'Draft') {
        throw redirect({ to: `/orders/draft/${params.id}`, search: redirectSearch(store) });
    }
    if (order.state === 'Modifying') {
        throw redirect({ to: `/orders/${params.id}/modify`, search: redirectSearch(store) });
    }

    return {
        breadcrumb: [{ path: '/orders', label: <Trans>Orders</Trans> }, order.code],
        scope: await loadOrderPage(context, params.id, 'order-detail', order, store),
    };
}

export async function loadDraftOrder(context: any, params: { id: string }, store?: string) {
    const order = await readOrder(context, params.id, store);

    if (order.state !== 'Draft') {
        throw redirect({ to: `/orders/${params.id}`, search: redirectSearch(store) });
    }

    return {
        breadcrumb: [{ path: '/orders', label: <Trans>Orders</Trans> }, order.code],
        scope: await loadOrderPage(context, params.id, 'order-detail', order, store),
    };
}

export async function loadModifyingOrder(context: any, params: { id: string }, store?: string) {
    const order = await readOrder(context, params.id, store);

    if (order.state === 'Draft') {
        throw redirect({ to: `/orders/draft/${params.id}`, search: redirectSearch(store) });
    }
    if (order.state !== 'Modifying') {
        throw redirect({ to: `/orders/${params.id}`, search: redirectSearch(store) });
    }

    return {
        breadcrumb: [
            { path: '/orders', label: <Trans>Orders</Trans> },
            order.code,
            { label: <Trans>Modify</Trans> },
        ],
        scope: await loadOrderPage(context, params.id, 'order-modify', order, store),
    };
}

export async function loadSellerOrder(
    context: any,
    params: { aggregateOrderId: string; sellerOrderId: string },
    store?: string,
) {
    if (!params.sellerOrderId || !params.aggregateOrderId) {
        throw new Error('Both seller order ID and aggregate order ID params are required');
    }

    const order = await readOrderScope(context, params.sellerOrderId, store);

    if (!order) {
        throw new Error(`Seller order with the ID ${params.sellerOrderId} was not found`);
    }

    // Verify this is actually a seller order by checking if it has an aggregateOrder
    if (!order.aggregateOrder) {
        throw new Error(`Order ${params.sellerOrderId} is not a seller order`);
    }

    // Verify the aggregate order ID matches
    if (order.aggregateOrder.id !== params.aggregateOrderId) {
        throw new Error(
            `Seller order ${params.sellerOrderId} does not belong to aggregate order ${params.aggregateOrderId}`,
        );
    }

    if (order.state === 'Draft') {
        throw redirect({ to: `/orders/draft/${params.sellerOrderId}`, search: redirectSearch(store) });
    }

    if (order.state === 'Modifying') {
        throw redirect({ to: `/orders/${params.sellerOrderId}/modify`, search: redirectSearch(store) });
    }

    return {
        breadcrumb: [
            { path: '/orders', label: <Trans>Orders</Trans> },
            {
                path: `/orders/${params.aggregateOrderId}`,
                label: order.aggregateOrder.code,
            },
            {
                path: `/orders/${params.aggregateOrderId}`,
                label: 'Seller orders',
            },
            order.code,
        ],
        scope: await loadOrderPage(context, params.sellerOrderId, 'seller-order-detail', order, store),
    };
}
