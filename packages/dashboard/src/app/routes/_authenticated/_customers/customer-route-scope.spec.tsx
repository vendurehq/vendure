import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    id: '1',
    search: {} as { store?: string },
    scope: { kind: 'GLOBAL' } as { kind: string; storeId?: string },
    canUseGlobal: true,
    loaderOptions: undefined as
        | undefined
        | { localScope?: (location: { search: Record<string, unknown> }) => unknown },
    // The scope of the LocalScopeProvider around the page
    providerScope: 'no LocalScopeProvider' as unknown,
    // The owner of a new customer, as the page's useNewEntityOwner gives it
    newOwner: undefined as undefined | { createdSearch?: unknown },
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({ options, useSearch: () => mocks.search }),
    useParams: () => ({ id: mocks.id }),
    useSearch: () => mocks.search,
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        isGlobal: mocks.scope.kind === 'GLOBAL',
        canUseGlobal: mocks.canUseGlobal,
        stores: { items: [{ id: '2' }, { id: '3' }], totalItems: 2 },
    }),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/framework/page/detail-page-route-loader.js', () => ({
    detailPageRouteLoader: (options: typeof mocks.loaderOptions) => {
        mocks.loaderOptions = options;
        return vi.fn();
    },
}));
vi.mock('../../../common/owner/use-new-entity-owner.js', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../common/owner/use-new-entity-owner.js')>();
    return {
        ...actual,
        useNewEntityOwner: (args: Parameters<typeof actual.useNewEntityOwner>[0]) => {
            const newOwner = actual.useNewEntityOwner(args);
            mocks.newOwner = newOwner;
            return newOwner;
        },
    };
});
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope }: { scope?: unknown }) => {
        mocks.providerScope = scope;
        return null;
    },
}));

import { Route } from './customers_.$id.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const options = (Route as unknown as { options: Record<string, any> }).options;

const Page = options.component as ComponentType & { preload?: () => Promise<void> };

// The router plugin code-splits the page, so the lazy component loads it first. Loading it
// transforms the whole page's module graph, which takes longer than a test may on a busy machine,
// so it is a hook with its own timeout.
beforeAll(() => Page.preload?.(), 120_000);

async function renderPage() {
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Page />));
    act(() => root.unmount());
}

// OSS-2005 — a customer opens in the Store of the order it is linked from
describe('the customer page', () => {
    beforeEach(() => {
        mocks.id = '1';
        mocks.search = {};
        mocks.scope = { kind: 'GLOBAL' };
        mocks.canUseGlobal = true;
        mocks.providerScope = 'no LocalScopeProvider';
        mocks.newOwner = undefined;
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

    // OSS-2005 — a global administrator picks the Store of a new customer on its page
    it("creates a global administrator's new customer in the Dashboard's Store by default", async () => {
        mocks.id = 'new';
        mocks.scope = { kind: 'STORE', storeId: '2' };
        await renderPage();
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it("creates a global administrator's new customer in the Store of its link over the Dashboard's", async () => {
        mocks.id = 'new';
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.search = { store: '3' };
        await renderPage();
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
        // The created customer opens in that Store
        expect(mocks.newOwner?.createdSearch).toEqual({ store: '3' });
    });

    it('waits for the Store of a new customer in All Stores with several Stores', async () => {
        mocks.id = 'new';
        await renderPage();
        expect(mocks.providerScope).toBeUndefined();
    });

    it("creates the new customer of an administrator who can't pick the Store in the Store of its link", async () => {
        mocks.id = 'new';
        mocks.canUseGlobal = false;
        // An administrator without a global role assignment works in a Store
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.search = { store: '3' };
        await renderPage();
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
    });
});
