import { getLocalScopeRequest, LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { addDetailQueryDocument } from '@/vdb/framework/form-engine/custom-form-component-extensions.js';
import { getDetailQueryOptions } from '@/vdb/framework/page/use-detail-page.js';
import { globalRegistry } from '@/vdb/framework/registry/global-registry.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { ScopeContext } from '@/vdb/providers/scope-provider.js';
import { DashboardScope, getScopeCoverage } from '@/vdb/utils/scope.js';
import { QueryClient, QueryClientProvider, useSuspenseQuery } from '@tanstack/react-query';
import { parse, print } from 'graphql';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { orderDetailDocument } from '../orders.graphql.js';

import {
    loadDraftOrder,
    loadModifyingOrder,
    loadRegularOrder,
    loadSellerOrder,
} from './order-detail-loaders.js';

const { query, useAuth } = vi.hoisted(() => ({
    query: vi.fn(),
    useAuth: vi.fn(),
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query },
    WITHOUT_SCOPE_HEADERS: { 'x-vendure-dashboard-without-scope': '1' },
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The calls of the order's full detail query, which the page reads */
const detailReads = () =>
    query.mock.calls.filter(([document]) => print(document).includes('query GetOrder('));
/** The calls of the query of the order's state, Store and Market */
const scopeReads = () =>
    query.mock.calls.filter(([document]) => print(document).includes('query GetOrderScope('));

describe('loadRegularOrder', () => {
    beforeEach(() => {
        globalRegistry.get('detailQueryDocumentRegistry').clear();
        query.mockReset();
    });

    it('includes registered order detail query extensions in the preloaded query', async () => {
        addDetailQueryDocument(
            'order-detail',
            parse(`
                query GetOrder($id: ID!) {
                    order(id: $id) {
                        lines {
                            quantity
                        }
                    }
                }
            `),
        );
        query.mockResolvedValue({
            order: {
                code: 'T_1',
                state: 'PaymentSettled',
            },
        });
        const context = {
            queryClient: {
                ensureQueryData: vi.fn(options => options.queryFn()),
            },
        };

        await loadRegularOrder(context, { id: '1' });

        expect(print(detailReads()[0][0])).toContain('quantity');
    });

    it('includes registered seller order detail query extensions in the preloaded query', async () => {
        addDetailQueryDocument(
            'seller-order-detail',
            parse(`
                query GetOrder($id: ID!) {
                    order(id: $id) {
                        lines {
                            quantity
                        }
                    }
                }
            `),
        );
        query.mockResolvedValue({
            order: {
                aggregateOrder: {
                    code: 'T_1',
                    id: 'aggregate-order-1',
                },
                code: 'T_2',
                state: 'PaymentSettled',
            },
        });
        const context = {
            queryClient: {
                ensureQueryData: vi.fn(options => options.queryFn()),
            },
        };

        await loadSellerOrder(context, {
            aggregateOrderId: 'aggregate-order-1',
            sellerOrderId: 'seller-order-1',
        });

        expect(print(detailReads()[0][0])).toContain('quantity');
    });

    it('includes registered order modification query extensions in the preloaded query', async () => {
        addDetailQueryDocument(
            'order-modify',
            parse(`
                query GetOrder($id: ID!) {
                    order(id: $id) {
                        lines {
                            quantity
                        }
                    }
                }
            `),
        );
        query.mockResolvedValue({
            order: {
                code: 'T_1',
                state: 'Modifying',
            },
        });
        const context = {
            queryClient: new QueryClient(),
        };

        await loadModifyingOrder(context, { id: '1' });

        expect(print(detailReads()[0][0])).toContain('quantity');
    });

    it('does not reuse an incompatible order detail preload after redirecting to modification', async () => {
        addDetailQueryDocument(
            'order-detail',
            parse(`
                query GetOrder($id: ID!) {
                    order(id: $id) {
                        lines {
                            code
                        }
                    }
                }
            `),
        );
        addDetailQueryDocument(
            'order-modify',
            parse(`
                query GetOrder($id: ID!) {
                    order(id: $id) {
                        lines {
                            quantity
                        }
                    }
                }
            `),
        );
        query.mockResolvedValue({
            order: {
                code: 'T_1',
                state: 'Modifying',
            },
        });
        const context = {
            queryClient: new QueryClient(),
        };

        await expect(loadRegularOrder(context, { id: '1' })).rejects.toBeDefined();
        await loadModifyingOrder(context, { id: '1' });

        // The order page sends the order to its modification after the read of its state only
        expect(detailReads()).toHaveLength(1);
        expect(print(detailReads()[0][0])).toContain('quantity');
    });
});

// OSS-2005
describe('the scope of an order page', () => {
    const { storeHeaderKey, marketCodeKey } = uiConfig.api;
    const superAdmin = { global: ['SuperAdmin'], stores: [], sellers: [] };
    const headersOf = (scope: DashboardScope) =>
        getLocalScopeRequest(scope, { global: true, storeIds: [], sellerIds: [] })?.requestHeaders;
    const headersSent = (calls: unknown[][]) => calls.map(([, , headers]) => headers);
    const scopeChecks = () =>
        query.mock.calls.filter(([document]) => print(document).includes('activeScope'));

    /**
     * Serves the order to the loader: the server refuses Store 9 and Market `xx`, and answers in
     * any other scope.
     */
    function serve(order: object, scopes: object = superAdmin) {
        query.mockImplementation(
            async (document: any, _variables: unknown, headers?: Record<string, string>) => {
                if (!print(document).includes('activeScope')) {
                    return { order };
                }
                if (headers?.[storeHeaderKey] === '9') {
                    throw { message: 'No Store 9', extensions: { code: 'ENTITY_NOT_FOUND' } };
                }
                if (headers?.[marketCodeKey] === 'xx') {
                    throw {
                        message: 'No Market xx',
                        extensions: { vendureCode: 'core.market-code-not-found' },
                    };
                }
                return { activeScope: { isGlobal: false, store: null, market: null, seller: null } };
            },
        );
        return { queryClient: new QueryClient(), auth: { isAuthenticated: true, scopes } };
    }

    const order = (fields: object) => ({ id: '1', code: 'T_1', state: 'PaymentSettled', ...fields });

    beforeEach(() => {
        globalRegistry.get('detailQueryDocumentRegistry').clear();
        query.mockReset();
    });

    it("reads the order in the Dashboard's scope, and the page's query in the order's Store and Market", async () => {
        const context = serve(order({ storeId: '2', market: { code: 'eu' } }));

        const result = await loadRegularOrder(context, { id: '1' });

        expect(result.scope).toEqual({ kind: 'STORE', storeId: '2', marketCode: 'eu' });
        expect(headersSent(scopeReads())).toEqual([undefined]);
        expect(headersSent(detailReads())).toEqual([headersOf(result.scope!)]);
        const pageQueries = context.queryClient.getQueryCache().findAll({ queryKey: ['DetailPage'] });
        expect(pageQueries.map(pageQuery => pageQuery.queryKey.at(-1))).toEqual(['local-scope:STORE:2::eu']);
    });

    it('reads the state of the order on each load, and its details once', async () => {
        const context = serve(order({ storeId: '2', market: null }));

        await loadRegularOrder(context, { id: '1' });
        await loadRegularOrder(context, { id: '1' });

        expect(scopeReads()).toHaveLength(2);
        expect(detailReads()).toHaveLength(1);
    });

    it('keeps the Store of the link for an order without a Store', async () => {
        const context = serve(order({ state: 'Draft', storeId: null, market: null }));

        const result = await loadDraftOrder(context, { id: '1' }, '3');

        expect(result.scope).toEqual({ kind: 'STORE', storeId: '3' });
        expect(headersSent(scopeReads())).toEqual([headersOf({ kind: 'STORE', storeId: '3' })]);
        expect(headersSent(detailReads())).toEqual([headersOf({ kind: 'STORE', storeId: '3' })]);
    });

    it('keeps the Store of the link when it redirects to the page for the order state', async () => {
        const context = serve(order({ state: 'Draft', storeId: '2', market: null }));

        const redirect = await loadRegularOrder(context, { id: '1' }, '3').catch(error => error);

        expect(redirect.options).toMatchObject({ to: '/orders/draft/1', search: { store: '3' } });
        expect(detailReads()).toEqual([]);
    });

    it("reads the order in the Dashboard's scope when the role assignments don't cover the link's Store", async () => {
        const storeTwoAdmin = {
            global: [],
            stores: [{ storeId: '2', permissions: ['ReadOrder'] }],
            sellers: [],
        };
        const context = serve(order({ storeId: '2', market: null }), storeTwoAdmin);

        const result = await loadRegularOrder(context, { id: '1' }, '3');

        expect(headersSent(scopeChecks())).not.toContainEqual(headersOf({ kind: 'STORE', storeId: '3' }));
        expect(headersSent(scopeReads())).toEqual([undefined]);
        expect(result.scope).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it("reads the order in the Dashboard's scope when the server refuses the link's Store", async () => {
        const context = serve(order({ storeId: '2', market: null }));

        const result = await loadRegularOrder(context, { id: '1' }, '9');

        expect(headersSent(scopeReads())).toEqual([undefined]);
        expect(result.scope).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it("reads the page's query without the order's Market when the server refuses it", async () => {
        const context = serve(order({ storeId: '2', market: { code: 'xx' } }));

        const result = await loadRegularOrder(context, { id: '1' });

        // The page's LocalScopeProvider leaves the Market out too
        expect(result.scope).toEqual({ kind: 'STORE', storeId: '2', marketCode: 'xx' });
        expect(headersSent(detailReads())).toEqual([headersOf({ kind: 'STORE', storeId: '2' })]);
    });

    it.each([
        ['in its Store and Market', { code: 'eu' }],
        ['in its Store, without a Market the server refuses', { code: 'xx' }],
    ])("gives the page's detail query the order which the loader read %s", async (_, market) => {
        const context = serve(order({ storeId: '2', market, lines: [] }));
        const { scope } = await loadRegularOrder(context, { id: '1' });
        useAuth.mockReturnValue(context.auth);
        const outer = { scope: undefined, coverage: getScopeCoverage(context.auth.scopes) } as any;
        let pageData: unknown;
        // The page's useDetailPage reads its detail query in the scope of the LocalScopeProvider
        function OrderPage() {
            pageData = useSuspenseQuery(
                getDetailQueryOptions(orderDetailDocument, { id: '1' }, {}, useLocalScope()),
            ).data;
            return null;
        }
        const root = createRoot(window.document.createElement('div'));

        await act(async () =>
            root.render(
                <QueryClientProvider client={context.queryClient}>
                    <ScopeContext.Provider value={outer}>
                        <LocalScopeProvider scope={scope}>
                            <Suspense fallback={null}>
                                <OrderPage />
                            </Suspense>
                        </LocalScopeProvider>
                    </ScopeContext.Provider>
                </QueryClientProvider>,
            ),
        );
        act(() => root.unmount());

        expect(pageData).toEqual({ order: expect.objectContaining({ id: '1', storeId: '2' }) });
        expect(detailReads()).toHaveLength(1);
    });
});
