import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Route } from './collections.js';

const mocks = vi.hoisted(() => ({
    api: { query: vi.fn(), mutate: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
    listProps: undefined as any,
    settings: {} as Record<string, unknown>,
    scope: { kind: 'GLOBAL' } as { kind: string; storeId?: string },
    readsAllStores: true,
    store: undefined as { id: string } | undefined,
    applyMove: vi.fn(),
    reload: vi.fn(),
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: mocks.api, WITHOUT_SCOPE_HEADERS: { all: 'stores' } }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: mocks.scope, store: mocks.store, isLoading: false }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasGlobalPermissions: () => mocks.readsAllStores }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/vdb/framework/page/list-page.js', () => ({
    ListPage: (props: unknown) => {
        mocks.listProps = props;
        return null;
    },
}));
vi.mock('@/vdb/hooks/use-owner-column.js', () => ({ useOwnerColumn: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', ...mocks.settings } }),
}));
vi.mock('./hooks/use-paginated-child-collections.js', () => ({
    reloadMovedCollections: mocks.reload,
    useCollectionRowsScope: () => ({ key: 'scope', requestHeaders: { store: '1' } }),
    usePaginatedChildCollections: () => ({
        childrenByParentId: {},
        handleLoadMoreChildren: vi.fn(),
        applyMove: mocks.applyMove,
    }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const topLevel = (id: string) => ({
    id,
    name: id,
    slug: id,
    parentId: 'root',
    children: [],
    breadcrumbs: ['root', id].map(crumb => ({ id: crumb, name: crumb, slug: crumb })),
});
const rows = ['1', '2', '3'].map(topLevel);

describe('CollectionListPage', () => {
    let root: Root;
    let queryClient: QueryClient;

    async function render(search: Record<string, unknown>) {
        vi.spyOn(Route, 'useSearch').mockReturnValue(search as never);
        const Page = Route.options.component as React.ComponentType;
        // The router plugin loads the component on demand
        await (Page as { preload?: () => Promise<unknown> }).preload?.();
        await act(async () =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <I18nProvider i18n={i18n}>
                        <Page />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
    }

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        i18n.loadAndActivate({ locale: 'en', messages: {} });
        mocks.settings = {};
        mocks.scope = { kind: 'GLOBAL' };
        mocks.readsAllStores = true;
        mocks.store = undefined;
        mocks.listProps = undefined;
        mocks.api.mutate.mockResolvedValue({});
        queryClient = new QueryClient();
        root = createRoot(document.createElement('div'));
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.restoreAllMocks();
    });

    it.each([
        ['the page size of the URL', { page: 2, perPage: 50 }, 51],
        ['the saved page size', { page: 2 }, 26],
        ['the first page', {}, 1],
    ])('sends the index among all top-level collections with %s', async (_, search, index) => {
        mocks.settings = { tableSettings: { 'collection-list': { pageSize: 25 } } };
        await render(search);
        await mocks.listProps.onReorder(0, 1, rows[0], rows);
        expect(mocks.api.mutate.mock.calls[0][1]).toEqual({
            input: { collectionId: '1', parentId: 'root', index },
        });
    });

    it.each([
        ['the whole list', {}, {}, false],
        ['a search', { search: 'x' }, {}, true],
        ['a sorted list', { sort: '-name' }, {}, true],
        ['a filter of the URL', { filters: [{ id: 'name', value: {} }] }, {}, true],
        ['a saved filter', {}, { columnFilters: [{ id: 'name', value: {} }] }, true],
        ['a page that is no number', { page: { a: 1 } }, {}, true],
        ['a negative page', { page: -1 }, {}, true],
        ['page zero, which the list shows as the first', { page: 0 }, {}, false],
        ['a saved filter that the URL clears', { filters: [] }, { columnFilters: [{}] }, false],
    ])(
        'allows a reorder only where the rows have their own order: %s',
        async (_, search, saved, disabled) => {
            mocks.settings = { tableSettings: { 'collection-list': saved } };
            await render(search);
            expect(mocks.listProps.disableDragAndDrop).toBe(disabled);
        },
    );

    it('rolls back a failed move, and reloads because the server may have done it', async () => {
        mocks.api.mutate.mockRejectedValue(new Error('timeout'));
        await render({});
        // The table puts the rows back when this rejects
        await expect(mocks.listProps.onReorder(0, 1, rows[0], rows)).rejects.toThrow('timeout');
        expect(mocks.applyMove).not.toHaveBeenCalled();
        expect(mocks.reload).toHaveBeenCalledWith(queryClient, ['root', 'root'], ['1']);
        expect(mocks.toast.success).not.toHaveBeenCalled();
    });

    it('reloads nothing when the server refuses the move', async () => {
        mocks.api.mutate.mockRejectedValue({ extensions: { code: 'FORBIDDEN' } });
        await render({});
        await expect(mocks.listProps.onReorder(0, 1, rows[0], rows)).rejects.toBeDefined();
        expect(mocks.reload).not.toHaveBeenCalled();
    });

    describe('URL params', () => {
        const validateSearch = Route.options.validateSearch as (s: object) => Record<string, unknown>;

        it.each([
            ['numbers, as the router parses them', { expanded: 5, search: 123 }, '5', '123'],
            ['text', { expanded: '5,6', search: 'x' }, '5,6', 'x'],
            ['a word that the router parses to a boolean', { search: true }, undefined, 'true'],
            ['objects', { expanded: { a: 1 }, search: { a: 1 } }, undefined, undefined],
            ['lists and null', { expanded: [5], search: null }, undefined, undefined],
        ])('keeps the text of %s', async (_, search, expanded, term) => {
            const valid = validateSearch({ ...search, page: 2 });
            expect(valid).toEqual({ expanded, search: term, page: 2 });
            await render(valid);
            // The list gets the same term, so it has all rows whenever a reorder is possible
            expect(mocks.listProps.disableDragAndDrop).toBe(term !== undefined);
        });
    });

    it('moves nothing in a Store when the index among all siblings is not known', async () => {
        mocks.scope = { kind: 'STORE', storeId: '1' };
        mocks.readsAllStores = false;
        mocks.api.query.mockResolvedValue({ collections: { items: [], totalItems: 0 } });
        await render({});
        await expect(mocks.listProps.onReorder(0, 1, rows[0], rows)).rejects.toThrow('position among all');
        expect(mocks.api.mutate).not.toHaveBeenCalled();
        expect(mocks.toast.error).toHaveBeenCalledTimes(1);

        // No hidden sibling can be before the first place
        await mocks.listProps.onReorder(2, 0, rows[2], rows);
        expect(mocks.api.mutate.mock.calls[0][1].input).toMatchObject({ collectionId: '3', index: 0 });
    });

    it('counts the siblings in All Stores only when the server uses the one Store there is', async () => {
        await render({});
        await mocks.listProps.onReorder(0, 1, rows[0], rows);
        expect(mocks.api.query).not.toHaveBeenCalled();
        expect(mocks.api.mutate.mock.calls[0][1].input).toMatchObject({ collectionId: '1', index: 1 });

        mocks.store = { id: '1' };
        const parentId = mocks.api.mutate.mock.calls[0][1].input.parentId;
        const children = ['hidden', '1', '2', '3'].map((id, position) => ({ id, position }));
        mocks.api.query.mockResolvedValue({
            item: { id: '1', parentId },
            neighbor: { id: '2', parentId, parent: { id: parentId, children } },
        });
        await render({});
        await mocks.listProps.onReorder(0, 1, rows[0], rows);
        expect(mocks.api.mutate.mock.calls[1][1].input).toMatchObject({ collectionId: '1', index: 2 });
    });
});
