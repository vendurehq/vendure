import { CONTENT_LANGUAGE_HEADER } from '@/vdb/graphql/content-language-headers.js';
import {
    UserSettingsContext,
    type UserSettingsContextType,
    UserSettingsProvider,
} from '@/vdb/providers/user-settings.js';
import { LS_KEY_USER_SETTINGS } from '@/vdb/storage-keys.js';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadMovedCollections, usePaginatedChildCollections } from './use-paginated-child-collections.js';

const apiMock = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

const session = vi.hoisted(() => ({ userId: '1', storeId: '1', scopes: { global: ['ReadCatalog'] } }));

vi.mock('@/vdb/graphql/api.js', () => ({ api: apiMock }));
vi.mock('@/vdb/graphql/scope-request-headers.js', () => ({
    getScopeRequestHeaders: (scope: { storeId: string }) => ({ store: scope.storeId }),
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({ user: { id: session.userId }, scopes: session.scopes }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: { kind: 'STORE', storeId: session.storeId } }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('usePaginatedChildCollections', () => {
    let container: HTMLDivElement;
    let root: Root;
    let queryClient: QueryClient;
    let settings: UserSettingsContextType;
    let hookResult: ReturnType<typeof usePaginatedChildCollections<{ id: string; name: string }>>;
    let fetchedLanguages: string[];
    let nameVersion: number;

    const fetchChildren = async (
        parentId: string,
        take: number,
        skip: number,
        headers?: Record<string, string>,
    ) => {
        const language = headers?.[CONTENT_LANGUAGE_HEADER] ?? 'no language';
        fetchedLanguages.push(language);
        return {
            items: [{ id: `${parentId}-child${skip}`, name: `${language}-${nameVersion}-skip${skip}` }],
            totalItems: take + 1,
        };
    };

    function Probe({ expandedIds }: Readonly<{ expandedIds: string[] }>) {
        settings = useContext(UserSettingsContext)!;
        hookResult = usePaginatedChildCollections({
            expandedIds,
            pageSize: 1,
            list: 'tree',
            fetchChildren,
        });
        return null;
    }

    async function flush() {
        for (let i = 0; i < 5; i++) {
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 0));
            });
        }
    }

    async function render(expandedIds: string[]) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <UserSettingsProvider queryClient={queryClient}>
                        <Probe expandedIds={expandedIds} />
                    </UserSettingsProvider>
                </QueryClientProvider>,
            );
        });
        await flush();
    }

    const childNames = (parentId: string) => hookResult.childrenByParentId[parentId]?.items.map(i => i.name);

    beforeEach(() => {
        localStorage.clear();
        localStorage.setItem(LS_KEY_USER_SETTINGS, JSON.stringify({ contentLanguage: 'en' }));
        fetchedLanguages = [];
        nameVersion = 1;
        apiMock.query.mockReset();
        apiMock.mutate.mockReset();
        apiMock.query.mockResolvedValue({ getSettingsStoreValue: null });
        apiMock.mutate.mockResolvedValue({ setSettingsStoreValue: { result: true } });
        queryClient = new QueryClient({ defaultOptions: { queries: { placeholderData: keepPreviousData } } });
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    it('loads the children of expanded parents in the current content language', async () => {
        await render(['1', '2']);

        expect(childNames('1')).toEqual(['en-1-skip0']);
        expect(childNames('2')).toEqual(['en-1-skip0']);
    });

    it('reloads the children of expanded parents when the content language changes', async () => {
        await render(['1', '2']);
        expect(childNames('1')).toEqual(['en-1-skip0']);

        await act(async () => settings.setContentLanguage('de'));
        await flush();

        expect(childNames('1')).toEqual(['de-1-skip0']);
        expect(childNames('2')).toEqual(['de-1-skip0']);
        expect(fetchedLanguages).toEqual(['en', 'en', 'de', 'de']);
    });

    it('loads further pages in the new content language after a change', async () => {
        await render(['1']);
        await act(async () => settings.setContentLanguage('de'));
        await flush();

        await act(async () => hookResult.handleLoadMoreChildren('1'));
        await flush();

        expect(childNames('1')).toEqual(['de-1-skip0', 'de-1-skip1']);
    });

    it('does not serve cached children of an earlier language when switching back', async () => {
        await render(['1']);
        await act(async () => settings.setContentLanguage('de'));
        await flush();
        expect(childNames('1')).toEqual(['de-1-skip0']);

        nameVersion = 2;
        await act(async () => settings.setContentLanguage('en'));
        await flush();

        expect(childNames('1')).toEqual(['en-2-skip0']);
    });

    it('does not refetch the children when the content language stays the same', async () => {
        await render(['1']);
        await act(async () => settings.setTheme('dark'));
        await flush();

        expect(fetchedLanguages).toEqual(['en']);
        expect(childNames('1')).toEqual(['en-1-skip0']);
    });
});

describe('usePaginatedChildCollections with changing children', () => {
    interface Child {
        id: string;
        parentId: string;
        breadcrumbs: Array<{ id: string }>;
    }
    const PAGE_SIZE = 3;

    let root: Root;
    let queryClient: QueryClient;
    let hookResult: ReturnType<typeof usePaginatedChildCollections<Child>>;
    /** The children of each parent on the server, in their order. */
    let server: Record<string, string[]>;
    let requests: string[];
    let answer: (() => Promise<void>) | undefined;

    const fetchChildren = async (
        parentId: string,
        take: number,
        skip: number,
        headers?: Record<string, string>,
    ) => {
        requests.push(`${parentId} ${skip}+${take}`);
        const prefix = headers?.store === '1' ? '' : `store${headers?.store}-`;
        const user = session.userId === '1' ? '' : `user${session.userId}-`;
        const ids = [...server[parentId]];
        await answer?.();
        return {
            items: ids.slice(skip, skip + take).map(id => ({
                id: `${user}${prefix}${id}`,
                parentId,
                breadcrumbs: [{ id: 'root' }, { id: parentId }, { id }],
            })),
            totalItems: ids.length,
        };
    };

    function Probe({ expandedIds }: Readonly<{ expandedIds: string[] }>) {
        hookResult = usePaginatedChildCollections<Child>({
            expandedIds,
            pageSize: PAGE_SIZE,
            list: 'tree',
            fetchChildren,
        });
        return null;
    }

    const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 20)));

    async function render(expandedIds: string[]) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <UserSettingsProvider>
                        <Probe expandedIds={expandedIds} />
                    </UserSettingsProvider>
                </QueryClientProvider>,
            );
        });
        await flush();
    }

    async function loadMore(parentId: string) {
        await act(async () => void hookResult.handleLoadMoreChildren(parentId));
        await flush();
    }

    /** Moves a child as the page does after a drop. The reload waits for the returned function. */
    async function move(id: string, from: string, to: string, index: number) {
        server[from] = server[from].filter(child => child !== id);
        server[to] = [...server[to].slice(0, index), id, ...server[to].slice(index)];
        const breadcrumbs = [{ id: 'root' }, { id: to }, { id }];
        const releases: Array<() => void> = [];
        answer = () => new Promise(resolve => releases.push(resolve));
        await act(async () => {
            hookResult.applyMove({ id, parentId: to, breadcrumbs }, from, to, index);
            void reloadMovedCollections(queryClient, [from, to], [id]);
        });
        await flush();
        answer = undefined;
        return async () => {
            releases.forEach(release => release());
            await flush();
        };
    }

    const shown = (parentId: string) => hookResult.childrenByParentId[parentId]?.items.map(({ id }) => id);
    const total = (parentId: string) => hookResult.childrenByParentId[parentId]?.totalItems;

    beforeEach(() => {
        localStorage.clear();
        session.userId = '1';
        session.storeId = '1';
        session.scopes = { global: ['ReadCatalog'] };
        const children = (parent: string) => Array.from({ length: 8 }, (_, i) => `${parent}${i}`);
        server = { A: children('A'), B: children('B') };
        requests = [];
        answer = undefined;
        apiMock.query.mockResolvedValue({ getSettingsStoreValue: null });
        apiMock.mutate.mockResolvedValue({ setSettingsStoreValue: { result: true } });
        queryClient = new QueryClient({
            defaultOptions: { queries: { placeholderData: keepPreviousData, retry: false } },
        });
        root = createRoot(document.createElement('div'));
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    it('loads one page more at a time, and only once for two clicks', async () => {
        await render(['A']);
        await act(async () => {
            void hookResult.handleLoadMoreChildren('A');
            void hookResult.handleLoadMoreChildren('A');
        });
        await flush();
        expect(shown('A')).toEqual(server.A.slice(0, 6));
        await loadMore('A');
        expect(shown('A')).toEqual(server.A);
        expect(requests).toEqual(['A 0+3', 'A 3+3', 'A 6+3']);
    });

    it('shows a parent that is expanded again without a request', async () => {
        await render(['A']);
        await loadMore('A');
        await render([]);
        await render(['A']);
        expect(shown('A')).toEqual(server.A.slice(0, 6));
        expect(requests).toEqual(['A 0+3', 'A 3+3']);
    });

    it('reorders the children and keeps the loaded pages', async () => {
        await render(['A']);
        await loadMore('A');
        const finishReload = await move('A5', 'A', 'A', 1);
        expect(shown('A')).toEqual(['A0', 'A5', 'A1', 'A2', 'A3', 'A4']);
        expect(total('A')).toBe(8);
        await finishReload();
        expect(shown('A')).toEqual(server.A.slice(0, 6));
        expect(requests).toEqual(['A 0+3', 'A 3+3', 'A 0+6']);
    });

    it('moves a child to another parent before the reload, with correct counts', async () => {
        await render(['A', 'B']);
        await loadMore('A');
        const finishReload = await move('A4', 'A', 'B', 3);
        expect(shown('A')).toEqual(['A0', 'A1', 'A2', 'A3', 'A5']);
        expect(shown('B')).toEqual(['B0', 'B1', 'B2', 'A4']);
        expect([total('A'), total('B')]).toEqual([7, 9]);
        await finishReload();
        expect(shown('A')).toEqual(server.A.slice(0, 5));
        expect(shown('B')).toEqual(server.B.slice(0, 4));
        expect([total('A'), total('B')]).toEqual([7, 9]);
        await loadMore('B');
        expect(shown('B')).toEqual(server.B.slice(0, 7));
    });

    it('reloads only the branches that a move changes', async () => {
        server.C = ['C0'];
        await render(['A', 'B', 'C']);
        requests = [];
        await (
            await move('A0', 'A', 'B', 0)
        )();
        expect(requests).toEqual(['A 0+3', 'B 0+4']);
    });

    it.each([
        ['a new branch', () => render(['A', 'B', 'C'])],
        ['the next page', () => loadMore('A')],
        [
            'a reload',
            async () => {
                await act(
                    async () =>
                        void queryClient.invalidateQueries({ queryKey: ['childCollections', 'tree', 'A'] }),
                );
                await flush();
            },
        ],
    ])('forgets all rows of the scope when the server refuses %s', async (_, request) => {
        await render(['A', 'B']);
        const cache = queryClient.getQueryCache();
        const scopeKey = cache.findAll({ queryKey: ['childCollections'] })[0].queryKey[3];
        queryClient.setQueryData(['collectionsForMove', 'term', scopeKey], 'targets');
        queryClient.setQueryData(['collectionsForMove', 'term', 'other scope'], 'other targets');
        server.C = ['C0'];
        requests = [];
        answer = () => Promise.reject({ extensions: { code: 'FORBIDDEN' } });
        await request();
        expect(hookResult.childrenByParentId).toEqual({});
        expect(queryClient.getQueryData(['collectionsForMove', 'term', scopeKey])).toBeUndefined();
        expect(queryClient.getQueryData(['collectionsForMove', 'term', 'other scope'])).toBe('other targets');
        // The refusal starts no request for the other rows
        expect(requests).toHaveLength(1);
    });

    it('keeps the rows and the next page available after an error', async () => {
        await render(['A']);
        answer = () => Promise.reject(new Error('offline'));
        await loadMore('A');
        expect(shown('A')).toEqual(server.A.slice(0, 3));
        answer = undefined;
        await loadMore('A');
        expect(shown('A')).toEqual(server.A.slice(0, 6));
    });

    it('ignores an answer for the Store that the user left', async () => {
        let release = () => {};
        answer = () => new Promise(resolve => (release = resolve));
        await render(['A']);
        answer = undefined;
        session.storeId = '2';
        await render(['A']);
        release();
        await flush();
        expect(shown('A')?.[0]).toBe('store2-A0');
    });

    it('takes over what another administrator changed in the meantime', async () => {
        await render(['A', 'B']);
        await loadMore('A');
        server.A = ['A7', ...server.A.slice(1, 7), 'new'];
        await (
            await move('A1', 'A', 'B', 0)
        )();
        expect(shown('A')).toEqual(server.A.slice(0, 5));
        expect(total('A')).toBe(server.A.length);
    });

    it('reloads the loaded rows when the next page shows that the children changed', async () => {
        await render(['A']);
        server.A = ['new', ...server.A];
        await loadMore('A');
        // The next page repeats A2, so five different rows are loaded
        expect(requests).toEqual(['A 0+3', 'A 3+3', 'A 0+5']);
        expect(shown('A')).toEqual(server.A.slice(0, 5));
        expect(total('A')).toBe(9);
    });

    it('keeps the next page when a reload of fewer rows is still running', async () => {
        await render(['A']);
        let release = () => {};
        answer = () => new Promise(resolve => (release = resolve));
        await act(async () => void queryClient.invalidateQueries({ queryKey: ['childCollections'] }));
        const releaseReload = release;
        answer = undefined;
        await loadMore('A');
        releaseReload();
        await flush();
        expect(shown('A')).toEqual(server.A.slice(0, 6));
    });

    it('reloads a parent with many loaded children in bounded pages', async () => {
        server.A = Array.from({ length: 250 }, (_, i) => `A${i}`);
        await render(['A']);
        const [key] = queryClient.getQueryCache().findAll({ queryKey: ['childCollections'] });
        await act(async () => {
            queryClient.setQueryData(key.queryKey, {
                items: server.A.slice(0, 230).map(id => ({ id, parentId: 'A', breadcrumbs: [] })),
                totalItems: 250,
            });
        });
        requests = [];
        await act(async () => void queryClient.invalidateQueries({ queryKey: ['childCollections'] }));
        await flush();
        expect(requests).toEqual(['A 0+100', 'A 100+100', 'A 200+30']);
        expect(shown('A')).toEqual(server.A.slice(0, 230));
    });

    it('has the loaded pages in the first render when the user comes back, and reloads them', async () => {
        await render(['A']);
        await loadMore('A');
        act(() => root.unmount());
        await new Promise(resolve => setTimeout(resolve, 5));
        requests = [];
        root = createRoot(document.createElement('div'));
        act(() =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <UserSettingsProvider>
                        <Probe expandedIds={['A']} />
                    </UserSettingsProvider>
                </QueryClientProvider>,
            ),
        );
        expect(shown('A')).toHaveLength(6);
        await flush();
        expect(requests).toEqual(['A 0+6']);
    });

    it.each([
        ['Store', () => (session.storeId = '2'), 'store2-A0'],
        ['administrator', () => (session.userId = '2'), 'user2-A0'],
        ['permission set', () => (session.scopes = { global: [] }), 'A0'],
    ])('never shows the rows of another %s', async (_, change, expectedFirst) => {
        await render(['A']);
        let release = () => {};
        answer = () => new Promise(resolve => (release = resolve));
        change();
        await render(['A']);
        expect(shown('A')).toBeUndefined();
        release();
        await flush();
        expect(shown('A')?.[0]).toBe(expectedFirst);
    });
});
