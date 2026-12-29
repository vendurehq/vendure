import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import {
    keepPreviousData,
    notifyManager,
    QueryClient,
    QueryClientProvider,
    QueryState,
} from '@tanstack/react-query';
import { DocumentNode } from 'graphql';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProductVariantsTable } from './product-variants-table.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const query = vi.hoisted(() => vi.fn());

vi.mock('virtual:admin-api-schema', async () => {
    const { getMockSchemaInfo } = await import('@/vdb/framework/document-introspection/testing-utils.js');
    const { schemaInfo } = getMockSchemaInfo();
    const Query = { ...schemaInfo.types.Query, productVariants: ['ProductVariantList', false, false, true] };
    return { schemaInfo: { ...schemaInfo, types: { ...schemaInfo.types, Query } } };
});
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query } }));
vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'product-detail' }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: 'GLOBAL' },
        coverage: { global: false, storeIds: [], sellerIds: [] },
        stores: { items: [], totalItems: 1, isLoading: false },
        sellers: { items: [], totalItems: 0 },
    }),
}));
// The table filters by Store in its own scope: the stand-in keeps the props it gets
const localScopeProps = vi.hoisted(() => ({ current: undefined as any }));
vi.mock('@/vdb/components/shared/local-scope-provider.js', async importOriginal => ({
    ...(await importOriginal()),
    LocalScopeProvider: (props: { children: unknown }) => {
        localScopeProps.current = props;
        return props.children;
    },
}));
const localScope = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => localScope.current }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ setTableSettings: () => undefined }),
}));
vi.mock('@/vdb/hooks/use-extended-list-query.js', () => ({
    useExtendedListQuery: (listQuery: DocumentNode) => listQuery,
}));
vi.mock('@/vdb/framework/document-introspection/add-custom-fields.js', () => ({
    addCustomFields: (listQuery: DocumentNode) => listQuery,
}));
vi.mock('@/vdb/framework/document-introspection/hooks.js', () => ({ useListQueryFields: () => [] }));
vi.mock('@/vdb/hooks/use-view-option-defaults.js', () => ({
    useViewOptionDefaults: () => ({ defaultColumnVisibility: {}, defaultColumnOrder: [] }),
}));
vi.mock('@/vdb/components/data-table/use-generated-columns.js', () => ({
    useGeneratedColumns: () => ({ columns: [{ id: 'id' }, { id: 'name' }], customFieldColumnNames: [] }),
}));

// Stands in for DataTable. Like DataTable, it owns the row selection and draws a skeleton
// while `data` is undefined.
vi.mock('@/vdb/components/data-table/data-table.js', () => ({
    DataTable: ({ data, page, onPageChange, rowCountKey }: any) => {
        const [selected, setSelected] = useState<string[]>([]);
        return (
            <div
                data-testid="table"
                data-selected={selected.join()}
                data-page={page}
                data-row-count-key={rowCountKey}
            >
                {data ? data.map((row: any) => <p key={row.id}>{row.name}</p>) : 'loading'}
                <button data-testid="select" onClick={() => setSelected([data[0].id])} />
                <button data-testid="next" onClick={() => onPageChange({}, 2, 10)} />
            </div>
        );
    },
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const LAPTOP = '1';
const TABLET = '2';
const names: Record<string, string> = { [LAPTOP]: 'Laptop 8GB', [TABLET]: 'Tablet 32GB' };

describe('ProductVariantsTable', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let requests: Array<{ productId: string; skip: number; respond: () => void; fail: () => void }>;

    beforeEach(() => {
        requests = [];
        query.mockImplementation(
            (_document, { productId, options }) =>
                new Promise((resolve, reject) => {
                    const items = [{ id: `${productId}-1`, name: names[productId] }];
                    requests.push({
                        productId,
                        skip: options.skip,
                        respond: () => resolve({ productVariants: { items, totalItems: 20 } }),
                        fail: () => reject(new Error('Failed to fetch')),
                    });
                }),
        );
        // The same default as the Dashboard's own client in app-providers.tsx
        queryClient = new QueryClient({
            defaultOptions: { queries: { placeholderData: keepPreviousData, retry: false } },
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        query.mockReset();
        localScope.current = undefined;
    });

    const show = (productId: string) =>
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <ProductVariantsTable productId={productId} />
                    </QueryClientProvider>
                </I18nProvider>,
            ),
        );
    /**
     * Settles the last request of a product. Waits until React Query has stored the result and has
     * told the components about it, and returns the stored state.
     */
    async function settle(productId: string, outcome: 'respond' | 'fail') {
        const request = requests.filter(r => r.productId === productId).at(-1);
        if (!request) {
            throw new Error(`The table sent no request for product ${productId}`);
        }
        let state: QueryState | undefined;
        await act(async () => {
            const componentsNotified = new Promise<void>(resolve => {
                const unsubscribe = queryClient.getQueryCache().subscribe(event => {
                    if (
                        event.type === 'updated' &&
                        (event.action.type === 'success' || event.action.type === 'error')
                    ) {
                        unsubscribe();
                        state = event.query.state;
                        // Runs after the component updates that are already in the queue
                        notifyManager.schedule(resolve);
                    }
                });
            });
            request[outcome]();
            await componentsNotified;
        });
        return state;
    }
    const respond = (productId: string) => settle(productId, 'respond');
    const fail = (productId: string) => settle(productId, 'fail');
    const table = () => container.querySelector<HTMLElement>('[data-testid="table"]');
    const click = (testId: string) =>
        act(() => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click());

    it('shows no rows of the previous product while the next product loads', async () => {
        show(LAPTOP);
        await respond(LAPTOP);
        expect(table()?.textContent).toBe('Laptop 8GB');

        show(TABLET);
        expect(table()?.textContent).toBe('loading');

        await respond(TABLET);
        expect(table()?.textContent).toBe('Tablet 32GB');
    });

    it('shows no rows of the previous product when the request of the next product fails', async () => {
        show(LAPTOP);
        await respond(LAPTOP);
        expect(table()?.textContent).toBe('Laptop 8GB');

        show(TABLET);
        expect(await fail(TABLET)).toMatchObject({ status: 'error', fetchStatus: 'idle' });
        expect(table()?.textContent).toBe('');
    });

    it('ignores a late response of the product that is no longer shown', async () => {
        show(LAPTOP);
        show(TABLET);
        await respond(TABLET);
        expect(table()?.textContent).toBe('Tablet 32GB');

        expect(await respond(LAPTOP)).toMatchObject({
            status: 'success',
            data: { productVariants: { items: [{ name: 'Laptop 8GB' }] } },
        });
        expect(table()?.textContent).toBe('Tablet 32GB');
    });

    it('shows the cached rows of a product at once when going back to it', async () => {
        show(LAPTOP);
        await respond(LAPTOP);
        show(TABLET);
        await respond(TABLET);

        show(LAPTOP);
        expect(table()?.textContent).toBe('Laptop 8GB');
        show(TABLET);
        expect(table()?.textContent).toBe('Tablet 32GB');
    });

    // OSS-2005 — the Store picked for one product is not the next product's
    it('forgets the Store filter of the table when the product changes', async () => {
        show(LAPTOP);
        expect(localScopeProps.current.scope).toBeUndefined();

        act(() => localScopeProps.current.onScopeChange({ kind: 'STORE', storeId: '2' }));
        expect(localScopeProps.current.scope).toEqual({ kind: 'STORE', storeId: '2' });

        show(TABLET);
        expect(localScopeProps.current.scope).toBeUndefined();
    });

    it('goes back to the first page when the Store filter changes', async () => {
        show(LAPTOP);
        await respond(LAPTOP);
        click('next');
        expect(table()?.dataset.page).toBe('2');

        localScope.current = { scope: { kind: 'STORE', storeId: '2' }, queryKey: 'local-scope:STORE:2' };
        show(LAPTOP);
        expect(table()?.dataset.page).toBe('1');
    });

    it('remembers the number of variants for each product and Store', () => {
        show(LAPTOP);
        expect(table()?.dataset.rowCountKey).toBe('product-variants:1');

        localScope.current = { scope: { kind: 'STORE', storeId: '2' }, queryKey: 'local-scope:STORE:2' };
        show(LAPTOP);
        expect(table()?.dataset.rowCountKey).toBe('product-variants:1:local-scope:STORE:2');
    });

    it('clears the selection and the page when the product changes', async () => {
        show(LAPTOP);
        await respond(LAPTOP);
        click('select');
        click('next');
        expect(table()?.dataset).toMatchObject({ selected: '1-1', page: '2' });

        show(TABLET);
        expect(table()?.dataset).toMatchObject({ selected: '', page: '1' });
        expect(requests.at(-1)).toMatchObject({ productId: TABLET, skip: 0 });
    });

    it('keeps the rows and the selection of the same product while its next page loads', async () => {
        show(LAPTOP);
        await respond(LAPTOP);
        click('select');
        click('next');
        show(LAPTOP);

        expect(requests.at(-1)).toMatchObject({ productId: LAPTOP, skip: 10 });
        expect(table()?.textContent).toBe('Laptop 8GB');
        expect(table()?.dataset.selected).toBe('1-1');
    });
});
