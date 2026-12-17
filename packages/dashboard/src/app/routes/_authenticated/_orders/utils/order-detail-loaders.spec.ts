import { getLocalScopeRequest } from '@/vdb/components/shared/local-scope-provider.js';
import { addDetailQueryDocument } from '@/vdb/framework/form-engine/custom-form-component-extensions.js';
import { globalRegistry } from '@/vdb/framework/registry/global-registry.js';
import { QueryClient } from '@tanstack/react-query';
import { parse, print } from 'graphql';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    loadDraftOrder,
    loadModifyingOrder,
    loadRegularOrder,
    loadSellerOrder,
} from './order-detail-loaders.js';

const { query } = vi.hoisted(() => ({
    query: vi.fn(),
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query },
}));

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

        expect(print(query.mock.calls[0][0])).toContain('quantity');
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

        expect(print(query.mock.calls[0][0])).toContain('quantity');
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

        expect(print(query.mock.calls[0][0])).toContain('quantity');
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

        expect(query).toHaveBeenCalledTimes(2);
        expect(print(query.mock.calls[1][0])).toContain('quantity');
    });
});

// OSS-2005
describe('the scope of an order page', () => {
    const coverage = { global: true, storeIds: [], sellerIds: [] };
    const headersOf = (scope: object) => getLocalScopeRequest(scope as any, coverage)?.requestHeaders;
    /** The request headers of each order query, in order */
    const orderQueryHeaders = () =>
        query.mock.calls
            .filter(([document]) => print(document).includes('order(id: $id)'))
            .map(([, , headers]) => headers);

    function serve(order: object) {
        query.mockImplementation(async (document: any) =>
            print(document).includes('activeScope') ? { activeScope: { isGlobal: false } } : { order },
        );
        return {
            queryClient: new QueryClient(),
            auth: { isAuthenticated: true, scopes: { global: ['SuperAdmin'], stores: [], sellers: [] } },
        };
    }

    beforeEach(() => {
        globalRegistry.get('detailQueryDocumentRegistry').clear();
        query.mockReset();
    });

    it("reads the order in the Store of the link, and gives the page the order's Store and Market", async () => {
        const context = serve({
            id: '1',
            code: 'T_1',
            state: 'PaymentSettled',
            storeId: '2',
            market: { id: '5', code: 'eu' },
        });

        const result = await loadRegularOrder(context, { id: '1' }, '3');

        expect(result.scope).toEqual({ kind: 'STORE', storeId: '2', marketCode: 'eu' });
        // One read, which the page's query in the order's scope gets
        expect(orderQueryHeaders()).toEqual([headersOf({ kind: 'STORE', storeId: '3' })]);
        // Only the page's query keeps it, so that the next load reads the order's current state
        const orderQueries = context.queryClient.getQueryCache().findAll({ queryKey: ['DetailPage'] });
        expect(orderQueries.map(query => query.queryKey.at(-1))).toEqual(['local-scope:STORE:2::eu']);
        expect(orderQueries[0].state.data).toEqual({
            order: expect.objectContaining({ id: '1', storeId: '2' }),
        });
    });

    it('keeps the Store of the link for an order without a Store', async () => {
        const context = serve({ id: '1', code: 'T_1', state: 'Draft', storeId: null, market: null });

        const result = await loadDraftOrder(context, { id: '1' }, '3');

        expect(result.scope).toEqual({ kind: 'STORE', storeId: '3' });
        // The page finds the order which the loader read
        expect(orderQueryHeaders()).toEqual([headersOf({ kind: 'STORE', storeId: '3' })]);
    });

    it('keeps the Store of the link when it redirects to the page for the order state', async () => {
        const context = serve({ id: '1', code: 'T_1', state: 'Draft', storeId: '2', market: null });

        const redirect = await loadRegularOrder(context, { id: '1' }, '3').catch(error => error);

        expect(redirect.options).toMatchObject({ to: '/orders/draft/1', search: { store: '3' } });
    });
});
