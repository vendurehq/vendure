import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    search: {} as { store?: string },
    navigate: vi.fn(),
    provider: undefined as
        | undefined
        | { scope: unknown; onScopeChange: (scope: { kind: string; storeId?: string }) => void },
    listPage: undefined as undefined | Record<string, any>,
    scope: { kind: 'GLOBAL' } as undefined | { kind: string; storeId?: string; sellerId?: string },
    storeCount: 2,
    sellerCount: 1,
    isGlobal: true,
    permissions: ['ReadOrder', 'ReadSettings'],
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    useNavigate: () => mocks.navigate,
    useSearch: ({ select }: { select: (search: object) => unknown }) => select(mocks.search),
    createFileRoute: () => (options: object) => ({
        options,
        useSearch: () => mocks.search,
        useNavigate: () => mocks.navigate,
    }),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({
    Trans: ({ message }: { message?: string }) => message ?? null,
    useLingui: () => ({ _: (d: { message?: string }) => d.message ?? '' }),
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: vi.fn() } }));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ children, ...props }: { children: ReactNode } & typeof mocks.provider) => {
        mocks.provider = props;
        return children;
    },
}));
vi.mock('@/vdb/framework/page/list-page.js', () => ({
    ListPage: ({ children, ...props }: { children: ReactNode }) => {
        mocks.listPage = props;
        return children;
    },
}));
vi.mock('@/vdb/framework/layout-engine/action-bar-item-wrapper.js', () => ({
    ActionBarItem: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/vdb/components/shared/store-picker-dialog.js', () => ({ StorePickerDialog: () => null }));
vi.mock('./hooks/use-create-draft-order.js', () => ({
    useCreateDraftOrder: () => ({ create: vi.fn(), isPickingStore: false, isPending: false }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        coverage: { global: mocks.isGlobal, storeIds: [], sellerIds: [] },
        canUseGlobal: true,
        stores: { items: [], totalItems: mocks.storeCount, isLoading: false },
        sellers: { items: [], totalItems: mocks.sellerCount },
    }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        hasPermissions: (list: string[]) => list.some(p => mocks.permissions.includes(p)),
    }),
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({ useServerConfig: () => undefined }));
vi.mock('@/vdb/hooks/use-dynamic-translations.js', () => ({
    useDynamicTranslations: () => ({ getTranslatedFieldName: (name: string) => name }),
}));

import { includeOnlySelectedListFields } from '@/vdb/framework/document-introspection/include-only-selected-list-fields.js';
import { print } from 'graphql';

import { Route } from './orders.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function renderPage() {
    const Page = (
        Route as unknown as { options: { component: ComponentType & { preload?: () => Promise<void> } } }
    ).options.component;
    // The router plugin code-splits the page, so the lazy component loads it first
    await Page.preload?.();
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Page />));
    act(() => root.unmount());
}

// OSS-2005 — the order list works in the Store of its `store` search param
describe('the order list', () => {
    beforeEach(() => {
        mocks.search = {};
        mocks.navigate.mockReset();
        mocks.scope = { kind: 'GLOBAL' };
        mocks.storeCount = 2;
        mocks.sellerCount = 1;
        mocks.isGlobal = true;
        localStorage.clear();
        mocks.permissions = ['ReadOrder', 'ReadSettings'];
    });

    it.each([
        [{ store: '2' }, { kind: 'STORE', storeId: '2' }],
        [{ store: 'all' }, { kind: 'GLOBAL' }],
        [{}, undefined],
    ])('works in the scope of %o', async (search, scope) => {
        mocks.scope = { kind: 'STORE', storeId: '1' };
        mocks.search = search;
        await renderPage();
        expect(mocks.provider?.scope).toEqual(scope);
    });

    it('keeps the Store of the filter in the URL, and goes back to the first page', async () => {
        await renderPage();
        const { onChange } = mocks.listPage!.facetedFilters.storeFilter.control;
        onChange(['3']);
        onChange(undefined);
        const searchOf = (call: number) =>
            mocks.navigate.mock.calls[call][0].search({ page: 4, sort: 'code' });
        expect(searchOf(0)).toEqual({ page: undefined, sort: 'code', store: '3' });
        expect(searchOf(1)).toEqual({ page: undefined, sort: 'code', store: undefined });
    });

    const storeFilterOf = () => mocks.listPage?.facetedFilters.storeFilter;
    const isStoreColumnVisible = () =>
        mocks.listPage?.setTableOptions({ state: { columnVisibility: { storeId: true } } }).state
            .columnVisibility.storeId;

    it('filters by Store and shows the Store of each order in a list of several Stores', async () => {
        await renderPage();
        expect(storeFilterOf().control.value).toBeUndefined();
        expect(isStoreColumnVisible()).toBe(true);
        // The column which the filter needs has no header and no content
        expect(mocks.listPage?.defaultVisibility.storeFilter).toBe(false);
    });

    it('has neither a Store filter nor a Store column with one Store', async () => {
        mocks.storeCount = 1;
        await renderPage();
        expect(storeFilterOf()).toBeUndefined();
        expect(isStoreColumnVisible()).toBe(false);
        expect(mocks.listPage?.customizeColumns.storeId.enableHiding).toBe(false);
    });

    it('has no Store column in a list of the orders of one Store', async () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        await renderPage();
        expect(storeFilterOf().title).toBe('Store');
        expect(isStoreColumnVisible()).toBe(false);
    });

    // OSS-2005 — a Seller lists their own orders, as on the Products list
    it('has a Store column and no Store filter in a Seller scope', async () => {
        mocks.scope = { kind: 'SELLER', sellerId: '4' };
        await renderPage();
        expect(storeFilterOf()).toBeUndefined();
        expect(isStoreColumnVisible()).toBe(true);
    });

    it('has a Seller column only when there are Sellers, or when it cannot know', async () => {
        const isSellerColumnVisible = () =>
            mocks.listPage?.setTableOptions({ state: { columnVisibility: { seller: true } } }).state
                .columnVisibility.seller;
        // Until the Sellers load for the first time
        mocks.sellerCount = 0;
        await renderPage();
        expect(isSellerColumnVisible()).toBe(true);

        mocks.sellerCount = 1;
        await renderPage();
        // The server's own Seller sells nothing
        expect(isSellerColumnVisible()).toBe(false);
        expect(mocks.listPage?.customizeColumns.seller.enableHiding).toBe(false);

        // On the next visit, the column stays out while the Sellers load
        mocks.sellerCount = 0;
        await renderPage();
        expect(isSellerColumnVisible()).toBe(false);

        mocks.sellerCount = 2;
        await renderPage();
        expect(isSellerColumnVisible()).toBe(true);

        // An administrator of some Stores can't list the Sellers
        mocks.sellerCount = 0;
        mocks.isGlobal = false;
        await renderPage();
        expect(isSellerColumnVisible()).toBe(true);
    });

    it('hides the Sales Channel column from an administrator who cannot read Sales Channels', async () => {
        await renderPage();
        expect(mocks.listPage?.customizeColumns.salesChannelId.enableHiding).toBe(true);
        mocks.permissions = ['ReadOrder'];
        await renderPage();
        expect(mocks.listPage?.customizeColumns.salesChannelId.enableHiding).toBe(false);
        const options = mocks.listPage?.setTableOptions({
            state: { columnVisibility: { salesChannelId: true } },
        });
        expect(options.state.columnVisibility.salesChannelId).toBe(false);
    });

    // The Store column shows only in a list of several Stores, and an administrator can hide it
    it.each(['code', 'customer'])(
        'reads the Store of each order for its %s link, with the Store column hidden',
        async column => {
            await renderPage();
            const { listQuery, customizeColumns } = mocks.listPage!;
            const query = includeOnlySelectedListFields(listQuery, [
                {
                    name: column,
                    isCustomField: false,
                    dependencies: customizeColumns[column].meta?.dependencies,
                },
            ]);
            expect(print(query)).toMatch(/\bstoreId\b/);
        },
    );
});
