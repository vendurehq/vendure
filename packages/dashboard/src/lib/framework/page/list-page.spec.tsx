import { getContentLanguageHeaders } from '@/vdb/graphql/content-language-headers.js';
import { getScopeTargetKey } from '@/vdb/utils/scope.js';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
} from '@tanstack/react-router';
import { parse } from 'graphql';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ListPage } from './list-page.js';

// Capture the props ListPage forwards to PaginatedListDataTable.
const captured: { props?: Record<string, any> } = {};
const settings = {
    contentLanguage: 'en',
    tableSettings: { products: { pageSize: 10, columnFilters: [{ id: 'enabled', value: { eq: true } }] } },
};
const scope = vi.hoisted(() => ({ current: { kind: 'STORE', storeId: '2' } }));
const setTableSettings = vi.fn();
const listQuery = parse('{ products { totalItems } }');

vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: (props: Record<string, any>) => {
        captured.props = props;
        return null;
    },
}));

vi.mock('../layout-engine/page-layout.js', () => ({
    Page: ({ children }: any) => <>{children}</>,
    PageTitle: ({ children }: any) => <>{children}</>,
    PageActionBar: ({ children }: any) => <>{children}</>,
    PageLayout: ({ children }: any) => <>{children}</>,
    FullWidthPageBlock: ({ children }: any) => <>{children}</>,
}));

vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ setTableSettings, settings, settingsReady: true }),
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: scope.current }),
}));

describe('ListPage', () => {
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        captured.props = undefined;
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        root = createRoot(document.createElement('div'));
        setTableSettings.mockReset();
        settings.tableSettings.products.pageSize = 10;
        settings.tableSettings.products.columnFilters = [{ id: 'enabled', value: { eq: true } }];
        setTableSettings.mockImplementation((_pageId, key, value) => {
            if (key === 'columnFilters') {
                settings.tableSettings.products.columnFilters = value;
            }
            if (key === 'pageSize') {
                settings.tableSettings.products.pageSize = value;
            }
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.unstubAllGlobals();
    });

    async function renderList(initialPath = '/products', props?: Partial<ComponentProps<typeof ListPage>>) {
        const rootRoute = createRootRoute();
        const route = createRoute({
            getParentRoute: () => rootRoute,
            path: 'products',
            component: () => (
                <ListPage route={route} pageId="products" title="Test" listQuery={listQuery} {...props} />
            ),
        });
        const history = createMemoryHistory({ initialEntries: [initialPath] });
        const router = createRouter({ routeTree: rootRoute.addChildren([route]), history });
        await act(async () => root.render(<RouterProvider router={router} />));
        return { history, router };
    }

    it('forwards transformQueryKey, disableViewOptions and includeSelectionColumn to PaginatedListDataTable', async () => {
        const transformQueryKey = (queryKey: any[]) => [...queryKey, 'extra'];
        await renderList('/products', {
            transformQueryKey,
            disableViewOptions: true,
            includeSelectionColumn: false,
        });

        expect(captured.props).toBeDefined();
        expect(captured.props?.transformQueryKey).toBe(transformQueryKey);
        expect(captured.props?.disableViewOptions).toBe(true);
        expect(captured.props?.includeSelectionColumn).toBe(false);
    });

    // OSS-1157 — the selection is kept per list and per Store or Seller scope
    it('keys the stored selection by route and active scope', async () => {
        await renderList();

        expect(captured.props?.selectionStorageKey).toBe(
            `/products:${getScopeTargetKey({ kind: 'STORE', storeId: '2' })}`,
        );
    });

    // OSS-1614
    it.each([
        { name: 'a column filter', filters: [{ id: 'enabled', value: { eq: false } }] },
        { name: 'explicit clearing', filters: [] },
    ])('uses $name from the URL on first load without persisting it', async ({ filters }) => {
        const search = new URLSearchParams({ filters: JSON.stringify(filters) });
        const { router, history } = await renderList(`/products?${search}`);
        expect(captured.props?.columnFilters).toEqual(filters);
        expect(captured.props?.controlledColumnFilters).toBe(true);
        expect(router.state.location.search.filters).toEqual(filters);
        expect(history.length).toBe(1);
        expect(setTableSettings).not.toHaveBeenCalled();
    });

    // OSS-1614
    it('restores saved defaults and explicit clearing through browser history', async () => {
        const defaults = settings.tableSettings.products.columnFilters;
        const { router, history } = await renderList('/products?page=2&extra=keep');
        expect(captured.props?.columnFilters).toEqual(defaults);
        expect(history.length).toBe(1);
        expect(router.state.location.search).toMatchObject({ filters: defaults, page: 2, extra: 'keep' });

        await act(async () => captured.props?.onFilterChange(undefined, []));
        expect(router.state.location.search).toMatchObject({ filters: [], page: 1, extra: 'keep' });
        expect(captured.props?.columnFilters).toEqual([]);
        expect(history.length).toBe(2);
        expect(setTableSettings).toHaveBeenCalledExactlyOnceWith('products', 'columnFilters', []);

        await act(async () => history.back());
        expect(captured.props?.columnFilters).toEqual(defaults);
        expect(captured.props?.page).toBe(2);
        await act(async () => history.forward());
        expect(captured.props?.columnFilters).toEqual([]);
        expect(captured.props?.page).toBe(1);
        expect(history.length).toBe(2);
        expect(setTableSettings).toHaveBeenCalledTimes(1);
    });

    // OSS-1614
    it('keeps the previous page size in history after the saved page size changes', async () => {
        const { history } = await renderList('/products?page=2');

        await act(async () => captured.props?.onPageChange(undefined, 1, 25));
        expect(captured.props?.itemsPerPage).toBe(25);
        expect(setTableSettings).toHaveBeenCalledExactlyOnceWith('products', 'pageSize', 25);

        await act(async () => history.back());
        expect(captured.props?.itemsPerPage).toBe(10);
        expect(captured.props?.page).toBe(2);
        expect(setTableSettings).toHaveBeenCalledTimes(1);
    });

    // OSS-1614
    it('applies the valid entries from a shared filter URL with malformed entries', async () => {
        const filter = { id: 'name', value: { contains: 'Chair' } };
        const search = new URLSearchParams({ filters: JSON.stringify([null, {}, filter]) });
        await renderList(`/products?${search}`);

        expect(captured.props?.columnFilters).toEqual([filter]);
        expect(setTableSettings).not.toHaveBeenCalled();
    });

    describe('with restoreOnBack', () => {
        beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
        afterEach(() => vi.useRealTimers());

        async function type(term: string) {
            await act(async () => captured.props?.onSearchInputChange(term));
            expect(captured.props?.searchTerm).toBe(term);
            await act(async () => vi.advanceTimersByTime(500));
        }

        it('keeps the search term in the URL without a history entry for each edit', async () => {
            const { router, history } = await renderList('/products?extra=keep', { restoreOnBack: true });
            await type('ca');
            await type('cactus');
            expect(router.state.location.search).toMatchObject({ search: 'cactus', page: 1, extra: 'keep' });
            expect(captured.props?.debouncedSearchTerm).toBe('cactus');
            expect(history.length).toBe(1);

            await type('');
            expect(router.state.location.search).not.toHaveProperty('search');
        });

        it('returns to the later page without the term on Back', async () => {
            const { history } = await renderList('/products?page=2', { restoreOnBack: true });
            await type('cactus');
            expect(captured.props?.page).toBe(1);
            expect(history.length).toBe(2);

            await act(async () => history.back());
            expect(captured.props?.page).toBe(2);
            expect(captured.props?.searchTerm).toBe('');
            expect(captured.props?.debouncedSearchTerm).toBe('');
        });

        it('keys and requests the rows by scope and content language', async () => {
            await renderList('/products', { restoreOnBack: true });
            const first = captured.props?.rowsScope;
            expect(first.requestHeaders).toEqual({
                [uiConfig.api.storeHeaderKey]: '2',
                ...getContentLanguageHeaders('en'),
            });

            settings.contentLanguage = 'de';
            scope.current = { kind: 'STORE', storeId: '3' };
            try {
                await renderList('/products', { restoreOnBack: true });
                expect(captured.props?.rowsScope.queryKey).not.toBe(first.queryKey);
                expect(captured.props?.rowsScope.requestHeaders).toEqual({
                    [uiConfig.api.storeHeaderKey]: '3',
                    ...getContentLanguageHeaders('de'),
                });
            } finally {
                settings.contentLanguage = 'en';
                scope.current = { kind: 'STORE', storeId: '2' };
            }
        });
    });

    it('leaves the search and the rows to the table without restoreOnBack', async () => {
        const onSearchInputChange = vi.fn();
        const { router } = await renderList('/products?search=cactus', {
            debouncedSearchTerm: 'fern',
            onSearchInputChange,
        });
        expect(captured.props?.searchTerm).toBeUndefined();
        expect(captured.props?.debouncedSearchTerm).toBe('fern');
        expect(captured.props?.onSearchInputChange).toBe(onSearchInputChange);
        await act(() => router.navigate({ to: '/products', search: { search: 'ivy' } } as never));
        expect(captured.props?.searchTerm).toBeUndefined();
        expect(captured.props?.rowsScope).toBeUndefined();
        expect(captured.props?.rowFocus).toBeUndefined();
    });
});
