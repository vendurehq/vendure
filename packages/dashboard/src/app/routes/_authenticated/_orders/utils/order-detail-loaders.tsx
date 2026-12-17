import { extendDetailFormQuery } from '@/vdb/framework/document-extension/extend-detail-form-query.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { getDetailQueryOptions } from '@/vdb/framework/page/use-detail-page.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { DashboardScope } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { hashKey } from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';

import { OrderDetail } from '../components/order-detail-shared.js';
import { orderDetailDocument } from '../orders.graphql.js';

import { getOrderReadScope, getOrderScope, loadOrderScope } from './order-scope.js';

type ScopeRequest = Awaited<ReturnType<typeof loadOrderScope>>;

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

async function ensureOrderWithIdExists(
    context: any,
    params: { id: string },
    pageId = 'order-detail',
    scopeRequest?: ScopeRequest,
): Promise<OrderDetail> {
    if (!params.id) {
        throw new Error('ID param is required');
    }

    const result: ResultOf<typeof orderDetailDocument> = await context.queryClient.ensureQueryData(
        getOrderQueryOptions(params.id, pageId, scopeRequest),
    );

    if (!result.order) {
        throw new Error(`Order with the ID ${params.id} was not found`);
    }
    return result.order;
}

function clearPreloadedOrder(context: any, id: string, scopeRequest: ScopeRequest) {
    context.queryClient.removeQueries({
        queryKey: getDetailQueryOptions(orderDetailDocument, { id }, {}, scopeRequest).queryKey,
        exact: true,
    });
}

/** The search params of the page a loader redirects to: the order is read in the same Store. */
function redirectSearch(store: string | undefined) {
    return store ? { store } : undefined;
}

/**
 * Returns the scope the order's page works in, the order's Store and Market, for the page's
 * `LocalScopeProvider`. The page's detail query in that scope gets the order which the loader read,
 * so that the page doesn't read it again: the order is the same in each scope which can read it.
 * The page refreshes only its own query, so the loader's read leaves the cache, and the next load
 * of one of the order's pages reads the order's current state.
 */
async function loadOrderPageScope(
    context: any,
    params: { id: string },
    pageId: string,
    read: { order: OrderDetail; scopeRequest: ScopeRequest },
    store: string | undefined,
): Promise<DashboardScope | undefined> {
    const scope = getOrderScope(read.order, store);
    const readQueryKey = getOrderQueryOptions(params.id, pageId, read.scopeRequest).queryKey;
    const pageQueryKey = getOrderQueryOptions(
        params.id,
        pageId,
        await loadOrderScope(context, scope),
    ).queryKey;
    if (hashKey(pageQueryKey) !== hashKey(readQueryKey)) {
        const readState = context.queryClient.getQueryState(readQueryKey);
        context.queryClient.setQueryData(pageQueryKey, readState?.data, {
            updatedAt: readState?.dataUpdatedAt,
        });
        context.queryClient.removeQueries({ queryKey: readQueryKey, exact: true });
    }
    return scope;
}

export async function commonRegularOrderLoader(
    context: any,
    params: { id: string },
    pageId = 'order-detail',
    store?: string,
): Promise<{ order: OrderDetail; scopeRequest: ScopeRequest }> {
    const scopeRequest = await loadOrderScope(context, getOrderReadScope(store));
    const order = await ensureOrderWithIdExists(context, params, pageId, scopeRequest);

    if (order.state === 'Draft') {
        clearPreloadedOrder(context, params.id, scopeRequest);
        throw redirect({
            to: `/orders/draft/${params.id}`,
            search: redirectSearch(store),
        });
    }
    return { order, scopeRequest };
}

export async function loadRegularOrder(context: any, params: { id: string }, store?: string) {
    const { order, scopeRequest } = await commonRegularOrderLoader(context, params, 'order-detail', store);

    if (order.state === 'Modifying') {
        clearPreloadedOrder(context, params.id, scopeRequest);
        throw redirect({
            to: `/orders/${params.id}/modify`,
            search: redirectSearch(store),
        });
    }

    return {
        breadcrumb: [{ path: '/orders', label: <Trans>Orders</Trans> }, order.code],
        scope: await loadOrderPageScope(context, params, 'order-detail', { order, scopeRequest }, store),
    };
}

export async function loadDraftOrder(context: any, params: { id: string }, store?: string) {
    const scopeRequest = await loadOrderScope(context, getOrderReadScope(store));
    const order = await ensureOrderWithIdExists(context, params, 'order-detail', scopeRequest);

    if (order.state !== 'Draft') {
        clearPreloadedOrder(context, params.id, scopeRequest);
        throw redirect({
            to: `/orders/${params.id}`,
            search: redirectSearch(store),
        });
    }

    return {
        breadcrumb: [{ path: '/orders', label: <Trans>Orders</Trans> }, order.code],
        scope: await loadOrderPageScope(context, params, 'order-detail', { order, scopeRequest }, store),
    };
}

export async function loadModifyingOrder(context: any, params: { id: string }, store?: string) {
    const { order, scopeRequest } = await commonRegularOrderLoader(context, params, 'order-modify', store);
    if (order.state !== 'Modifying') {
        clearPreloadedOrder(context, params.id, scopeRequest);
        throw redirect({
            to: `/orders/${params.id}`,
            search: redirectSearch(store),
        });
    }

    return {
        breadcrumb: [
            { path: '/orders', label: <Trans>Orders</Trans> },
            order.code,
            { label: <Trans>Modify</Trans> },
        ],
        scope: await loadOrderPageScope(context, params, 'order-modify', { order, scopeRequest }, store),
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

    const scopeRequest = await loadOrderScope(context, getOrderReadScope(store));
    const result: ResultOf<typeof orderDetailDocument> = await context.queryClient.ensureQueryData(
        getOrderQueryOptions(params.sellerOrderId, 'seller-order-detail', scopeRequest),
    );

    if (!result.order) {
        throw new Error(`Seller order with the ID ${params.sellerOrderId} was not found`);
    }

    // Verify this is actually a seller order by checking if it has an aggregateOrder
    if (!result.order.aggregateOrder) {
        throw new Error(`Order ${params.sellerOrderId} is not a seller order`);
    }

    // Verify the aggregate order ID matches
    if (result.order.aggregateOrder.id !== params.aggregateOrderId) {
        throw new Error(
            `Seller order ${params.sellerOrderId} does not belong to aggregate order ${params.aggregateOrderId}`,
        );
    }

    if (result.order.state === 'Draft') {
        clearPreloadedOrder(context, params.sellerOrderId, scopeRequest);
        throw redirect({
            to: `/orders/draft/${params.sellerOrderId}`,
            search: redirectSearch(store),
        });
    }

    if (result.order.state === 'Modifying') {
        clearPreloadedOrder(context, params.sellerOrderId, scopeRequest);
        throw redirect({
            to: `/orders/${params.sellerOrderId}/modify`,
            search: redirectSearch(store),
        });
    }

    return {
        breadcrumb: [
            { path: '/orders', label: <Trans>Orders</Trans> },
            {
                path: `/orders/${params.aggregateOrderId}`,
                label: result.order.aggregateOrder.code,
            },
            {
                path: `/orders/${params.aggregateOrderId}`,
                label: 'Seller orders',
            },
            result.order.code,
        ],
        scope: await loadOrderPageScope(
            context,
            { id: params.sellerOrderId },
            'seller-order-detail',
            { order: result.order, scopeRequest },
            store,
        ),
    };
}
