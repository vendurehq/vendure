import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    // The page's scope, as useLocalScope returns it inside a LocalScopeProvider
    localScope: undefined as { requestHeaders: Record<string, string> } | undefined,
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: mocks.query },
    WITHOUT_SCOPE_HEADERS: {},
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: { kind: 'STORE', storeId: '3' } }) }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ permissionsLoaded: true, hasPermissions: () => true }),
}));

import { useStoreMarkets } from './use-store-settings-lists.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function renderStoreMarkets() {
    function Probe() {
        useStoreMarkets('3');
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
    act(() => root.unmount());
}

// OSS-2005 — the Store page's tables share this hook with the Market and SalesChannel pages
describe('useStoreMarkets()', () => {
    beforeEach(() => {
        mocks.query.mockReset();
        mocks.query.mockResolvedValue({ markets: { items: [], totalItems: 0 } });
        mocks.localScope = undefined;
    });

    it("sends the query in the Dashboard's scope outside a LocalScopeProvider, as before", async () => {
        await renderStoreMarkets();

        expect(mocks.query).toHaveBeenCalledTimes(1);
        expect(mocks.query.mock.calls[0]).toHaveLength(2);
    });

    it("sends the query in the page's scope inside a LocalScopeProvider", async () => {
        mocks.localScope = { requestHeaders: { 'vendure-store': '__global__' } };
        await renderStoreMarkets();

        expect(mocks.query).toHaveBeenCalledTimes(1);
        expect(mocks.query.mock.calls[0][2]).toEqual({ 'vendure-store': '__global__' });
    });
});
