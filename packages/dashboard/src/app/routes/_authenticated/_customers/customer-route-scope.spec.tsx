import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    search: {} as { store?: string },
    loaderOptions: undefined as
        | undefined
        | { localScope?: (location: { search: Record<string, unknown> }) => unknown },
    // The scope of the LocalScopeProvider around the page
    providerScope: 'no LocalScopeProvider' as unknown,
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({ options, useSearch: () => mocks.search }),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/framework/page/detail-page-route-loader.js', () => ({
    detailPageRouteLoader: (options: typeof mocks.loaderOptions) => {
        mocks.loaderOptions = options;
        return vi.fn();
    },
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope }: { scope?: unknown }) => {
        mocks.providerScope = scope;
        return null;
    },
}));

import { Route } from './customers_.$id.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const options = (Route as unknown as { options: Record<string, any> }).options;

async function renderPage() {
    const Page = options.component as ComponentType & { preload?: () => Promise<void> };
    // The router plugin code-splits the page, so the lazy component loads it first
    await Page.preload?.();
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Page />));
    act(() => root.unmount());
}

// OSS-2005 — a customer opens in the Store of the order it is linked from
describe('the customer page', () => {
    beforeEach(() => {
        mocks.search = {};
        mocks.providerScope = 'no LocalScopeProvider';
    });

    it('keeps the Store of its link in the search params', () => {
        expect(options.validateSearch({ store: 2 })).toEqual({ store: '2' });
        expect(options.validateSearch({})).toEqual({});
        expect(options.loaderDeps({ search: { store: '2' } })).toEqual({ store: '2' });
    });

    it.each([
        [{ store: 2 }, { kind: 'STORE', storeId: '2' }],
        [{}, undefined],
    ])('loads the customer in the scope of %o', (search, scope) => {
        expect(mocks.loaderOptions?.localScope?.({ search })).toEqual(scope);
    });

    it.each([
        [{ store: '2' }, { kind: 'STORE', storeId: '2' }],
        [{}, undefined],
    ])('works in the scope of %o', async (search, scope) => {
        mocks.search = search;
        await renderPage();
        expect(mocks.providerScope).toEqual(scope);
    });
});
