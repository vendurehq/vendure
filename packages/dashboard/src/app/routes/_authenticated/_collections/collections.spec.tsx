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
    applyMove: vi.fn(),
    reload: vi.fn(),
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: mocks.api }));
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

    it('opens a link with one expanded collection, which the router parses to a number', async () => {
        const validateSearch = Route.options.validateSearch as (s: object) => { expanded?: string };
        expect(validateSearch({ expanded: 5, search: 'x' })).toEqual({ expanded: '5', search: 'x' });
        await render(validateSearch({ expanded: 5 }));
        expect(mocks.listProps).toBeDefined();
    });
});
