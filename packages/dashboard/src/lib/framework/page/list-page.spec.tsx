import { getContentLanguageHeaders } from '@/vdb/graphql/content-language-headers.js';
import { CURRENT_USER_QUERY_KEY } from '@/vdb/providers/auth.js';
import { getScopeTargetKey } from '@/vdb/utils/scope.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
} from '@tanstack/react-router';
import { parse } from 'graphql';
import { act, type ComponentProps, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ListPage } from './list-page.js';
import { MAX_REMEMBERED_TERMS } from './remembered-search-terms.js';
import { checkSession } from './session-check.js';

// Capture the props ListPage forwards to PaginatedListDataTable.
const captured: { props?: Record<string, any>; rerender?: () => void } = {};
const settings = {
    contentLanguage: 'en',
    tableSettings: { products: { pageSize: 10, columnFilters: [{ id: 'enabled', value: { eq: true } }] } },
};
const scope = vi.hoisted(() => ({ current: { kind: 'STORE', storeId: '2' } }));
const auth = vi.hoisted(() => ({ current: { user: { id: '1' }, scopes: { stores: ['2'] } as object } }));
const setTableSettings = vi.fn();
const listQuery = parse('{ products { totalItems } }');

vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: (props: Record<string, any>) => {
        captured.props = props;
        return null;
    },
}));

const query = vi.hoisted(() => vi.fn());
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query }, WITHOUT_SCOPE_HEADERS: {} }));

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

vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => auth.current }));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: scope.current }),
}));

describe('ListPage', () => {
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;

    beforeEach(() => {
        captured.props = undefined;
        queryClient = new QueryClient();
        queryClient.setQueryData(CURRENT_USER_QUERY_KEY, { me: { id: '1' } });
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
            component: () => {
                [, captured.rerender] = useReducer(count => count + 1, 0);
                return (
                    <ListPage route={route} pageId="products" title="Test" listQuery={listQuery} {...props} />
                );
            },
        });
        const history = createMemoryHistory({ initialEntries: [initialPath] });
        const detail = createRoute({
            getParentRoute: () => rootRoute,
            path: 'detail',
            component: () => null,
        });
        const router = createRouter({ routeTree: rootRoute.addChildren([route, detail]), history });
        await act(async () =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <RouterProvider router={router} />
                </QueryClientProvider>,
            ),
        );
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

        it('keys the rows by administrator, session and role assignments', async () => {
            const signedIn = auth.current;
            const keys = [];
            try {
                for (const current of [
                    signedIn,
                    { ...signedIn, user: { id: '2' } },
                    // The same administrator after a sign-out, or with other role assignments
                    { ...signedIn, scopes: { ...signedIn.scopes } },
                    signedIn,
                ]) {
                    auth.current = current;
                    await renderList('/products', { restoreOnBack: true });
                    keys.push(captured.props?.rowsScope.queryKey);
                }
            } finally {
                auth.current = signedIn;
            }
            expect(new Set(keys).size).toBe(3);
            expect(keys[3]).toBe(keys[0]);
        });

        describe('with the search term out of the URL', () => {
            const signedIn = auth.current;
            const withoutUrl = { restoreOnBack: { searchInUrl: false } };
            afterEach(() => {
                auth.current = signedIn;
                scope.current = { kind: 'STORE', storeId: '2' };
            });

            const terms = () => [captured.props?.searchTerm, captured.props?.debouncedSearchTerm];
            const openDetail = (router: Awaited<ReturnType<typeof renderList>>['router']) =>
                act(() => router.navigate({ to: '/detail' } as never));

            it('restores the term on Back, and has none on a new visit', async () => {
                const { router, history } = await renderList('/products?search=ignored', withoutUrl);
                expect(terms()).toEqual(['', '']);
                await type('ann@example.com');
                expect(terms()).toEqual(['ann@example.com', 'ann@example.com']);
                expect(JSON.stringify(router.latestLocation)).not.toContain('ann');
                expect(JSON.stringify(history.location)).not.toContain('ann');

                await openDetail(router);
                await act(async () => history.back());
                expect(terms()).toEqual(['ann@example.com', 'ann@example.com']);

                await openDetail(router);
                await act(() => router.navigate({ to: '/products' } as never));
                expect(terms()).toEqual(['', '']);
            });

            it('changes the term together with the page, in both directions', async () => {
                const { history } = await renderList('/products?page=2', withoutUrl);
                const seen: string[] = [];
                const see = () => seen.push(`${captured.props?.page}:${captured.props?.debouncedSearchTerm}`);
                const original = captured.props;
                Object.defineProperty(captured, 'props', {
                    configurable: true,
                    get: () => current,
                    set: value => {
                        current = value;
                        see();
                    },
                });
                let current = original;
                try {
                    await type('ann');
                    expect([captured.props?.page, ...terms()]).toEqual([1, 'ann', 'ann']);
                    expect(history).toHaveLength(2);
                    await act(async () => captured.props?.onPageChange(undefined, 3, 10));
                    expect([captured.props?.page, ...terms()]).toEqual([3, 'ann', 'ann']);

                    await act(async () => history.go(-2));
                    expect([captured.props?.page, ...terms()]).toEqual([2, '', '']);
                    await act(async () => history.forward());
                    expect([captured.props?.page, ...terms()]).toEqual([1, 'ann', 'ann']);
                } finally {
                    Object.defineProperty(captured, 'props', {
                        configurable: true,
                        writable: true,
                        value: current,
                    });
                }
                // A pair such as page 2 with the new term would send a request that nobody asked for
                expect(new Set(seen)).toEqual(new Set(['2:', '1:ann', '3:ann']));
            });

            it.each([
                ['another administrator', () => (auth.current = { ...signedIn, user: { id: '2' } })],
                ['a new session', () => (auth.current = { ...signedIn, scopes: { ...signedIn.scopes } })],
                ['another Store', () => (scope.current = { kind: 'STORE', storeId: '3' })],
            ])('does not give the term to %s', async (_, change) => {
                const { router, history } = await renderList('/products', withoutUrl);
                await type('ann');
                await openDetail(router);
                change();
                await act(async () => history.back());
                expect(terms()).toEqual(['', '']);
            });

            it('does not bring the term back when the first administrator returns', async () => {
                const { router, history } = await renderList('/products', withoutUrl);
                await type('ann');
                await openDetail(router);
                auth.current = { ...signedIn, user: { id: '2' } };
                await act(async () => history.back());
                await openDetail(router);
                auth.current = signedIn;
                await act(async () => history.back());
                expect(terms()).toEqual(['', '']);
            });

            it.each([
                ['another administrator', () => (auth.current = { ...signedIn, user: { id: '2' } })],
                ['other role assignments', () => (auth.current = { ...signedIn, scopes: { stores: ['3'] } })],
            ])('drops the term and the pending input for %s while the list is open', async (_, change) => {
                const { router, history } = await renderList('/products', withoutUrl);
                await type('ann');
                await act(async () => captured.props?.onSearchInputChange('ann@example.com'));
                change();
                await act(async () => captured.rerender?.());
                expect(terms()).toEqual(['', '']);
                await act(async () => vi.advanceTimersByTime(500));
                expect(terms()).toEqual(['', '']);

                await openDetail(router);
                await act(async () => history.back());
                expect(terms()).toEqual(['', '']);
                await type('bob');
                expect(terms()).toEqual(['bob', 'bob']);
            });

            it.each([
                ['shows the term', 'the session is confirmed', '1'],
                ['forgets the term', 'the session has expired', undefined],
                ['forgets the term', 'another user is signed in', '2'],
            ])('%s of a list that opened during a check when %s', async (_, __, userId) => {
                const confirmed = userId === '1';
                const { router, history } = await renderList('/products', withoutUrl);
                await type('ann@example.com');
                await openDetail(router);
                let answer = () => {};
                query.mockReturnValueOnce(
                    new Promise((resolve, reject) => {
                        answer = () =>
                            userId ? resolve({ me: { id: userId } }) : reject(new Error('FORBIDDEN'));
                    }),
                );
                const onUnconfirmed = vi.fn();
                checkSession(queryClient, onUnconfirmed);
                await act(async () => history.back());
                expect(captured.props?.searchTerm).toBe('');
                // The list sends no request, which could have the term, before the answer
                expect(captured.props).toMatchObject({ queryEnabled: false, isLoading: true });

                answer();
                await act(async () => vi.advanceTimersByTimeAsync(1));
                const term = confirmed ? 'ann@example.com' : '';
                expect(terms()).toEqual([term, term]);
                expect(captured.props).toMatchObject({ queryEnabled: undefined, isLoading: undefined });
                expect(onUnconfirmed).toHaveBeenCalledTimes(confirmed ? 0 : 1);
                await openDetail(router);
                await act(async () => history.back());
                expect(terms()).toEqual([term, term]);
            });

            it('does not pause a list again for a check that starts while it is open', async () => {
                const { router, history } = await renderList('/products', withoutUrl);
                await openDetail(router);
                for (const paused of [true, false]) {
                    query.mockRejectedValueOnce(new Error('FORBIDDEN'));
                    checkSession(queryClient, () => {});
                    if (paused) await act(async () => history.back());
                    else await act(async () => vi.advanceTimersByTimeAsync(0));
                    expect(captured.props?.queryEnabled).toBe(paused ? false : undefined);
                    await act(async () => vi.advanceTimersByTimeAsync(1));
                    expect(captured.props?.queryEnabled).toBeUndefined();
                }
            });

            it('drops the term of the open list when the session has expired', async () => {
                await renderList('/products', withoutUrl);
                await type('ann@example.com');
                query.mockRejectedValueOnce(new Error('FORBIDDEN'));
                checkSession(queryClient, () => {});
                await act(async () => vi.advanceTimersByTimeAsync(1));
                expect(terms()).toEqual(['', '']);
            });

            it('forgets the oldest term when there are too many', async () => {
                const { router, history } = await renderList('/products', withoutUrl);
                await type('oldest');
                for (let page = 2; page <= MAX_REMEMBERED_TERMS + 2; page++) {
                    await act(async () => captured.props?.onPageChange(undefined, page, 10));
                }
                await type('newest');
                await openDetail(router);
                // The first entry has no term any more, so the list keeps the one it shows
                await act(async () => history.back());
                await act(async () => history.go(1 - history.length + 1));
                expect(captured.props?.page).toBe(1);
                expect(terms()).toEqual(['newest', 'newest']);
            });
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
