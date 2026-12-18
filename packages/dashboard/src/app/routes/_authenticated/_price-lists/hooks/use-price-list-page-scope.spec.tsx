import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { query, mutate, navigate, WITHOUT_SCOPE } = vi.hoisted(() => ({
    query: vi.fn(),
    mutate: vi.fn(),
    navigate: vi.fn(),
    WITHOUT_SCOPE: { 'without-scope': '1' },
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: WITHOUT_SCOPE }));
// The page works in All Stores, whatever the Dashboard's scope: the plain api would send its Store
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: { kind: 'GLOBAL' }, isGlobal: true }),
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({
    useLocalScope: () => ({ requestHeaders: WITHOUT_SCOPE, queryKey: 'local-scope:GLOBAL' }),
}));
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => navigate,
    useSearch: () => ({ store: 'all' }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useDuplicatePriceList } from './use-duplicate-price-list.js';
import { usePriceListMarkets } from './use-price-list-markets.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sharedOwner = { kind: 'GLOBAL' as const, storeId: null, sellerId: null };
const sharedList = {
    name: 'Shared',
    code: 'shared',
    currencyCode: 'USD',
    marketIds: [],
    priority: 0,
    enabled: true,
    owner: sharedOwner,
    targets: [],
};

// OSS-2005 — a price list page works in its own scope, such as All Stores for a shared list,
// whatever the Dashboard's scope is
describe("the price list hooks in the page's scope", () => {
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;

    function render(Probe: () => null) {
        root = createRoot(document.createElement('div'));
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
        return act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <Probe />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
    }

    beforeEach(() => {
        query.mockReset().mockResolvedValue({ marketCurrencyCodes: ['USD', 'EUR', 'USD'] });
        mutate.mockReset().mockResolvedValue({ createPriceList: { id: '9' } });
        navigate.mockReset();
    });

    afterEach(() => act(() => root.unmount()));

    it("gives a shared list the currencies of every Store's Markets, read in the page's scope", async () => {
        let result: ReturnType<typeof usePriceListMarkets> | undefined;
        await render(() => {
            result = usePriceListMarkets(sharedOwner);
            return null;
        });
        await vi.waitFor(() => expect(result?.currencies).toEqual(['EUR', 'USD']));
        // A global scope lists the Markets of a given Store only, so it asks for none
        expect(query).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledWith(expect.anything(), {}, WITHOUT_SCOPE);
        expect(result?.markets).toEqual([]);
        expect(
            queryClient.getQueryCache().find({ queryKey: ['priceListCurrencyCodes', 'local-scope:GLOBAL'] }),
        ).toBeDefined();
    });

    it("creates a copy in another currency in the page's scope, and opens it there", async () => {
        let duplicate: ReturnType<typeof useDuplicatePriceList> | undefined;
        await render(() => {
            duplicate = useDuplicatePriceList(sharedList);
            return null;
        });
        await act(async () => duplicate!.duplicate('EUR'));
        expect(mutate).toHaveBeenCalledWith(expect.anything(), expect.anything(), WITHOUT_SCOPE);
        await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
        expect(navigate).toHaveBeenCalledWith({
            to: '/price-lists/$id',
            params: { id: '9' },
            search: { store: 'all' },
        });
    });
});
