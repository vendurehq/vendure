import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
    useNavigate,
} from '@tanstack/react-router';
import { print, type DocumentNode } from 'graphql';
import { act, type ComponentType, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { Route } from './stores.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, useScope, useUserSettings, list, permissions } = vi.hoisted(() => ({
    query: vi.fn(),
    useScope: vi.fn(),
    useUserSettings: vi.fn(),
    list: { recordsDefaults: false, mounts: 0, query: undefined as DocumentNode | undefined },
    permissions: { held: [] as string[] },
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query } }));
vi.mock('@/vdb/hooks/use-store-list-headers.js', () => ({ useStoreListHeaders: () => ({}) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        permissionsLoaded: true,
        hasPermissions: (wanted: string[]) => wanted.some(p => permissions.held.includes(p)),
    }),
}));
vi.mock('@/vdb/framework/page/list-page.js', () => ({ ListPage }));
vi.mock('./components/store-bulk-actions.js', () => ({ DeleteStoresBulkAction: () => null }));

const one = { items: [{ id: '7' }], totalItems: 1 };

// Like the real list page, optionally record the default search on its own route on mount.
function ListPage({ listQuery }: { listQuery: DocumentNode }) {
    list.query = listQuery;
    const navigate = useNavigate({ from: '/stores' });
    useEffect(() => {
        list.mounts += 1;
    }, []);
    useEffect(() => {
        if (list.recordsDefaults) {
            void navigate({ search: (prev: object) => ({ ...prev, perPage: 10 }) as never, replace: true });
        }
    }, [navigate]);
    return <div>Store list</div>;
}

const Page = Route.options.component as ComponentType & { preload?: () => Promise<void> };

// The router plugin code-splits the page, so the lazy component loads it first. Loading it
// transforms the whole page's module graph, which takes longer than a test may on a busy machine,
// so it is a hook with its own timeout.
beforeAll(() => Page.preload?.(), 120_000);

async function enter(path: string, { slowStore = false } = {}) {
    const parent = createRootRoute();
    const history = createMemoryHistory({ initialEntries: ['/', path] });
    const router = createRouter({
        routeTree: parent.addChildren([
            createRoute({ getParentRoute: () => parent, path: '/', component: () => <div>Home</div> }),
            createRoute({
                getParentRoute: () => parent,
                path: 'stores',
                validateSearch: Route.options.validateSearch,
                component: () => <Page />,
            }),
            createRoute({
                getParentRoute: () => parent,
                path: 'stores/$id',
                loader: () => (slowStore ? new Promise(resolve => setTimeout(resolve, 20)) : undefined),
                component: () => <div>Store</div>,
            }),
        ]),
        history,
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    onTestFinished(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });
    await act(async () => {
        root.render(
            <QueryClientProvider client={client}>
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <RouterProvider router={router} />
                </I18nProvider>
            </QueryClientProvider>,
        );
    });
    // The first load has ended when the router has a resolved location
    await settle(() => expect(router.state.resolvedLocation).toBeDefined());
    return { history, router, container };
}

// Runs timers and renders inside act until the assertion holds. Every timer fires inside act, as in
// a fixed wait, but the test goes on as soon as the outcome is there. A busy runner gets 5 seconds.
async function settle(assertion: () => void) {
    const deadline = Date.now() + 5000;
    for (;;) {
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 5)));
        try {
            return assertion();
        } catch (error) {
            if (Date.now() > deadline) {
                throw error;
            }
        }
    }
}

describe('Stores navigation', () => {
    beforeEach(() => {
        useScope.mockReturnValue({
            stores: one,
            scope: { kind: 'STORE', storeId: '7' },
            store: one.items[0],
        });
        useUserSettings.mockReturnValue({ settingsReady: true, settings: {} });
        query.mockReset().mockResolvedValue({ stores: one });
        list.recordsDefaults = false;
        list.mounts = 0;
        list.query = undefined;
        permissions.held = ['ReadStore', 'ReadSettings'];
    });

    it('replaces an ordinary visit for scoped staff so Back skips the redirect', async () => {
        const { history, container } = await enter('/stores');
        await settle(() => expect(container.textContent).toBe('Store'));
        expect(history.location.pathname).toBe('/stores/7');
        expect(history.length).toBe(2);
        await act(async () => history.back());
        expect(history.location.pathname).toBe('/');
    });

    it('keeps the redirect while the Store loads, before the list records its defaults', async () => {
        list.recordsDefaults = true;
        const { history, container } = await enter('/stores', { slowStore: true });
        await settle(() => expect(container.textContent).toBe('Store'));
        expect(history.location.pathname).toBe('/stores/7');
        expect(list.mounts).toBe(0);
    });

    // Right after a client navigation the router's resolved location is still the previous page
    it('redirects a client navigation to the Stores page', async () => {
        list.recordsDefaults = true;
        const { router, history, container } = await enter('/');
        await act(async () => router.navigate({ to: '/stores' }));
        await settle(() => expect(container.textContent).toBe('Store'));
        expect(history.location.pathname).toBe('/stores/7');
        expect(list.mounts).toBe(0);
    });

    it.each(['list=true', 'page=2', 'perPage=25', 'filters=[]', 'search=shop', 'sort=code'])(
        'keeps the explicit list for %s',
        async search => {
            const { history, container } = await enter(`/stores?${search}`);
            expect(history.location.pathname).toBe('/stores');
            expect(container.textContent).toBe('Store list');
            expect(query).not.toHaveBeenCalled();
        },
    );

    it('stays on the explicit list after client navigation and clearing a search', async () => {
        const { router, history, container } = await enter('/stores/7');
        await act(async () => router.navigate({ to: '/stores', search: { list: true } }));
        expect(container.textContent).toBe('Store list');
        await act(async () => history.push('/stores?list=true&search=shop'));
        await act(async () => history.push('/stores?list=true'));
        expect(container.textContent).toBe('Store list');
        expect(history.location.href).toBe('/stores?list=true');
        expect(query).not.toHaveBeenCalled();
    });

    it('keeps saved filters even before the list records them in the URL', async () => {
        useUserSettings.mockReturnValue({
            settingsReady: true,
            settings: { tableSettings: { 'store-list': { columnFilters: [{ id: 'code', value: 'shop' }] } } },
        });
        expect((await enter('/stores')).container.textContent).toBe('Store list');
        expect(query).not.toHaveBeenCalled();
    });

    it('does not redirect during a slow request or after a failed coverage check', async () => {
        let reject!: (error: Error) => void;
        query.mockReturnValue(
            new Promise((_resolve, fail) => {
                reject = fail;
            }),
        );
        const { history, container } = await enter('/stores');
        expect(history.location.pathname).toBe('/stores');
        await act(async () => reject(new Error('Offline')));
        await settle(() => expect(container.textContent).toBe('Store list'));
        expect(history.location.pathname).toBe('/stores');
    });

    it('rechecks the covered total before using a cached Store', async () => {
        query.mockResolvedValue({ stores: { items: [{ id: '7' }, { id: '8' }], totalItems: 2 } });
        const { container } = await enter('/stores');
        await settle(() => expect(container.textContent).toBe('Store list'));
    });

    // The server refuses Store.defaultSalesChannel without ReadSettings or ReadSalesChannel in
    // the Store, and that error fails the whole Store list.
    it('lists Stores without their default SalesChannel for a reader without SalesChannel access', async () => {
        permissions.held = ['ReadStore'];
        expect((await enter('/stores?list=true')).container.textContent).toBe('Store list');
        expect(print(list.query!)).not.toContain('defaultSalesChannel');
    });

    it('lists the default SalesChannel for a reader with SalesChannel access', async () => {
        permissions.held = ['ReadStore', 'ReadSalesChannel'];
        await enter('/stores?list=true');
        expect(print(list.query!)).toContain('defaultSalesChannel');
    });
});
