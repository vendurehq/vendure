import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    // The page's scope, as useLocalScope returns it inside a LocalScopeProvider
    localScope: undefined as { requestHeaders: Record<string, string>; queryKey: unknown } | undefined,
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query }, WITHOUT_SCOPE_HEADERS: {} }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: { kind: 'STORE', storeId: '3' }, market: undefined, setMarket: vi.fn() }),
}));

import { useMarketPicker } from './use-market-picker.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function renderMarketPicker() {
    let isVisible = false;
    function Probe() {
        isVisible = useMarketPicker().isVisible;
        return null;
    }
    const queryClient = new QueryClient();
    const root = createRoot(document.createElement('div'));
    await act(async () =>
        root.render(
            <QueryClientProvider client={queryClient}>
                <Probe />
            </QueryClientProvider>,
        ),
    );
    // The answer of the query renders in a task of its own
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    const queryKeys = queryClient
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey);
    act(() => root.unmount());
    return { queryKeys, isVisible };
}

// OSS-2005 — a page can work in a Store the Dashboard's scope can't read, such as the Store of a
// shipping method test
describe('useMarketPicker()', () => {
    beforeEach(() => {
        mocks.query.mockReset();
        mocks.query.mockResolvedValue({ store: { markets: { items: [] } } });
        mocks.localScope = undefined;
    });

    it("lists the Markets in the Dashboard's scope outside a LocalScopeProvider, as before", async () => {
        const { queryKeys } = await renderMarketPicker();

        expect(mocks.query).toHaveBeenCalledTimes(1);
        expect(mocks.query.mock.calls[0]).toHaveLength(2);
        expect(queryKeys).toEqual([['storeMarkets', '3', undefined]]);
    });

    it("lists the Markets in the page's scope inside a LocalScopeProvider", async () => {
        mocks.localScope = { requestHeaders: { 'vendure-store': '3' }, queryKey: 'local-scope:STORE:3' };
        const { queryKeys } = await renderMarketPicker();

        expect(mocks.query.mock.calls[0][2]).toEqual({ 'vendure-store': '3' });
        // The page's key keeps its Markets apart from those the Dashboard's scope reads
        expect(queryKeys).toEqual([['storeMarkets', '3', 'local-scope:STORE:3']]);
    });

    it('is visible for a Store with several Markets, on a page with a scope of its own only', async () => {
        const markets = [{ code: 'de' }, { code: 'ch' }];
        mocks.query.mockResolvedValue({ store: { markets: { items: markets } } });
        expect((await renderMarketPicker()).isVisible).toBe(false);

        mocks.localScope = { requestHeaders: {}, queryKey: 'local-scope:STORE:3' };
        expect((await renderMarketPicker()).isVisible).toBe(true);

        mocks.query.mockResolvedValue({ store: { markets: { items: markets.slice(1) } } });
        expect((await renderMarketPicker()).isVisible).toBe(false);
    });
});
