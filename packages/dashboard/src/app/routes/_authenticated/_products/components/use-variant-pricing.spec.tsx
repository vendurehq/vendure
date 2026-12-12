import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const useScopeMock = vi.hoisted(() => vi.fn());
const useQueryMock = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: useScopeMock }));
vi.mock('@tanstack/react-query', async importOriginal => ({
    ...(await importOriginal<typeof import('@tanstack/react-query')>()),
    useQuery: useQueryMock,
}));

import { useVariantPricing } from './variant-generation-fields.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const markets = { markets: { items: [{ id: '1', currencyCode: 'EUR' }] } };

// A variant created before the currency is known would be created without a price
describe('useVariantPricing()', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let result: ReturnType<typeof useVariantPricing> | undefined;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    async function render(scope: object, query: { data?: unknown; isPending: boolean }) {
        useScopeMock.mockReturnValue({ isGlobal: false, isLoading: false, ...scope });
        useQueryMock.mockReturnValue(query);
        function Probe() {
            result = useVariantPricing();
            return null;
        }
        await act(async () => {
            root.render(<Probe />);
        });
    }

    it('is loading while the scope is loading', async () => {
        await render({ isLoading: true }, { isPending: true });
        expect(result?.isLoading).toBe(true);
    });

    it('is loading while the currencies to pick from are loading', async () => {
        await render({ isGlobal: true }, { isPending: true });
        expect(result).toMatchObject({ isLoading: true, picksCurrency: true, currencyCode: undefined });
    });

    it('is loaded once the currencies are loaded, and picks the first', async () => {
        await render({ isGlobal: true }, { data: markets, isPending: false });
        expect(result).toMatchObject({ isLoading: false, picksCurrency: true, currencyCode: 'EUR' });
    });

    it("does not wait for the currencies in a scope with a Market, and uses the Market's currency", async () => {
        await render({ market: { currencyCode: 'GBP' } }, { isPending: true });
        expect(result).toMatchObject({ isLoading: false, picksCurrency: false, currencyCode: 'GBP' });
    });
});
