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
    storePicker: undefined as undefined | Record<string, any>,
    setScope: vi.fn(),
    scope: { kind: 'GLOBAL' } as undefined | { kind: string; storeId?: string; sellerId?: string },
    coverage: { global: true, storeIds: [] as string[], sellerIds: [] as string[] },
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
vi.mock('../../../common/settings-store/store-picker.js', () => ({
    StorePicker: (props: Record<string, unknown>) => {
        mocks.storePicker = props;
        return null;
    },
}));
vi.mock('@/vdb/components/shared/store-picker-dialog.js', () => ({ StorePickerDialog: () => null }));
vi.mock('./hooks/use-create-draft-order.js', () => ({
    useCreateDraftOrder: () => ({ create: vi.fn(), isPickingStore: false, isPending: false }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        coverage: mocks.coverage,
        canUseGlobal: mocks.coverage.global,
        setScope: mocks.setScope,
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
        mocks.setScope.mockReset();
        mocks.storePicker = undefined;
        mocks.scope = { kind: 'GLOBAL' };
        mocks.coverage = { global: true, storeIds: [], sellerIds: [] };
        mocks.permissions = ['ReadOrder', 'ReadSettings'];
    });

    it.each([
        [{ store: '2' }, { kind: 'STORE', storeId: '2' }],
        [{ store: 'all' }, { kind: 'GLOBAL' }],
        [{}, undefined],
    ])('works in the scope of %o', async (search, scope) => {
        mocks.search = search;
        await renderPage();
        expect(mocks.provider?.scope).toEqual(scope);
    });

    it('keeps the Store picked in the URL, and goes back to the first page', async () => {
        await renderPage();
        mocks.provider?.onScopeChange({ kind: 'STORE', storeId: '3' });
        mocks.provider?.onScopeChange({ kind: 'GLOBAL' });
        const searchOf = (call: number) =>
            mocks.navigate.mock.calls[call][0].search({ page: 4, sort: 'code' });
        expect(searchOf(0)).toEqual({ page: undefined, sort: 'code', store: '3' });
        expect(searchOf(1)).toEqual({ page: undefined, sort: 'code', store: 'all' });
    });

    it('offers "All Stores" to an administrator who can work globally', async () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        await renderPage();
        expect(mocks.storePicker?.value).toBe('2');
        expect(mocks.storePicker?.allStores.selected).toBe(false);
        mocks.storePicker?.onChange('3');
        mocks.storePicker?.allStores.onSelect();
        expect(mocks.setScope.mock.calls).toEqual([[{ kind: 'STORE', storeId: '3' }], [{ kind: 'GLOBAL' }]]);
    });

    it('shows "All Stores" as picked in the global scope', async () => {
        await renderPage();
        expect(mocks.storePicker?.value).toBeUndefined();
        expect(mocks.storePicker?.allStores.selected).toBe(true);
    });

    // A loading scope covers no orders yet: it is not "All Stores"
    it('shows neither a Store nor "All Stores" as picked while the scope loads', async () => {
        mocks.scope = undefined;
        await renderPage();
        expect(mocks.storePicker?.value).toBeUndefined();
        expect(mocks.storePicker?.allStores.selected).toBe(false);
    });

    // OSS-2005 — a Seller lists their own orders, as on the Products list
    it('has no Store picker in a Seller scope', async () => {
        mocks.scope = { kind: 'SELLER', sellerId: '4' };
        await renderPage();
        expect(mocks.storePicker).toBeUndefined();
    });

    it('offers Stores only to an administrator of several Stores', async () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.coverage = { global: false, storeIds: ['2', '3'], sellerIds: [] };
        await renderPage();
        expect(mocks.storePicker?.value).toBe('2');
        expect(mocks.storePicker?.allStores).toBeUndefined();
    });

    it('has no Store picker for an administrator of one Store', async () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.coverage = { global: false, storeIds: ['2'], sellerIds: [] };
        await renderPage();
        expect(mocks.storePicker).toBeUndefined();
    });

    it('hides the Sales channel column from an administrator who cannot read Sales channels', async () => {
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

    // The Store column is hidden by default, and its visibility is a setting of each administrator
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
