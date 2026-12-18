import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = await vi.hoisted(async () => {
    const { createContext } = await import('react');
    return {
        // The scope of the LocalScopeProvider which a component is in
        ProviderScope: createContext<unknown>('outside a LocalScopeProvider'),
        // The scope which the route loader gives the page
        loaderScope: { kind: 'STORE', storeId: '2', marketCode: 'eu' },
        // The scope each component of the page found
        seen: [] as unknown[],
    };
});

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({
        options,
        useParams: () => ({ id: '1', aggregateOrderId: '1', sellerOrderId: '3' }),
        useLoaderData: () => ({ scope: mocks.loaderScope }),
    }),
    Link: () => null,
    useNavigate: () => vi.fn(),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: vi.fn(), mutate: () => vi.fn() },
    WITHOUT_SCOPE_HEADERS: {},
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', async importOriginal => {
    const { createElement } = await import('react');
    return {
        ...(await importOriginal()),
        LocalScopeProvider: ({ scope, children }: { scope?: unknown; children: ReactNode }) =>
            createElement(mocks.ProviderScope.Provider, { value: scope }, children),
    };
});
vi.mock('@/vdb/hooks/use-local-scope.js', async () => {
    const { useContext } = await import('react');
    return {
        useLocalScope: () => {
            mocks.seen.push(useContext(mocks.ProviderScope));
            return undefined;
        },
    };
});
vi.mock('./components/order-detail-shared.js', async () => {
    const { useLocalScope } = await import('@/vdb/hooks/use-local-scope.js');
    return {
        OrderDetailShared: () => {
            useLocalScope();
            return null;
        },
    };
});
vi.mock('./components/seller-orders-card.js', () => ({ SellerOrdersCard: () => null }));
vi.mock('@/vdb/framework/page/use-detail-page.js', () => ({
    useDetailPage: () => ({ entity: undefined, refreshEntity: vi.fn(), form: {} }),
}));
vi.mock('@/vdb/framework/form-engine/use-generated-form.js', () => ({
    useGeneratedForm: () => ({ form: {} }),
}));
vi.mock('@/vdb/hooks/use-custom-field-config.js', () => ({ useCustomFieldConfig: () => [] }));
vi.mock('./utils/order-detail-loaders.js', () => ({
    loadDraftOrder: vi.fn(),
    loadRegularOrder: vi.fn(),
    loadSellerOrder: vi.fn(),
}));

import { Route as SellerOrderRoute } from './orders_.$aggregateOrderId_.seller-orders.$sellerOrderId.js';
import { Route as OrderRoute } from './orders_.$id.js';
import { Route as DraftOrderRoute } from './orders_.draft.$id.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const componentOf = (route: unknown) =>
    (route as { options: { component: ComponentType & { preload?: () => Promise<void> } } }).options
        .component;

// OSS-2005 — the whole page of an order works in the order's Store and Market
describe('the pages of an order', () => {
    beforeEach(() => {
        mocks.seen = [];
    });

    it.each([
        ['order', OrderRoute],
        ['draft order', DraftOrderRoute],
        ['seller order', SellerOrderRoute],
    ])("work in the scope which the %s route's loader gives", async (_, route) => {
        const Page = componentOf(route);
        // The router plugin code-splits the page, so the lazy component loads it first
        await Page.preload?.();
        const root = createRoot(window.document.createElement('div'));

        await act(async () =>
            root.render(
                <QueryClientProvider client={new QueryClient()}>
                    <Page />
                </QueryClientProvider>,
            ),
        );
        act(() => root.unmount());

        expect(mocks.seen.length).toBeGreaterThan(0);
        expect(mocks.seen.every(scope => scope === mocks.loaderScope)).toBe(true);
    });
});
