import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: { kind: 'GLOBAL' } }) }));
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
    DataTable: ({ data, page, onPageChange }: any) => {
        const [selected, setSelected] = useState<string[]>([]);
        return (
            <div data-testid="table" data-selected={selected.join()} data-page={page}>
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

// OSS-1953: the table of one product showed the rows and the selection of another product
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
    });

    // React Query tells the components about a result in a timeout
    const settle = (action: () => void) =>
        act(async () => {
            action();
            await new Promise(resolve => setTimeout(resolve));
        });
    const show = (productId: string) =>
        settle(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <ProductVariantsTable productId={productId} />
                    </QueryClientProvider>
                </I18nProvider>,
            ),
        );
    const requestsOf = (productId: string) => requests.filter(r => r.productId === productId);
    const respond = (productId: string) => settle(() => requestsOf(productId).forEach(r => r.respond()));
    const fail = (productId: string) => settle(() => requestsOf(productId).forEach(r => r.fail()));
    const table = () => container.querySelector<HTMLElement>('[data-testid="table"]');
    const click = (testId: string) =>
        settle(() => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click());

    it('shows no rows of the previous product while the next product loads', async () => {
        await show(LAPTOP);
        await respond(LAPTOP);
        expect(table()?.textContent).toBe('Laptop 8GB');

        await show(TABLET);
        expect(table()?.textContent).toBe('loading');

        await respond(TABLET);
        expect(table()?.textContent).toBe('Tablet 32GB');
    });

    it('shows no rows of the previous product when the request of the next product fails', async () => {
        await show(LAPTOP);
        await respond(LAPTOP);
        expect(table()?.textContent).toBe('Laptop 8GB');

        await show(TABLET);
        await fail(TABLET);
        expect(table()?.textContent).toBe('');
    });

    it('ignores a late response of the product that is no longer shown', async () => {
        await show(LAPTOP);
        await show(TABLET);
        await respond(TABLET);
        await respond(LAPTOP);
        expect(table()?.textContent).toBe('Tablet 32GB');
    });

    it('shows the cached rows of a product at once when going back to it', async () => {
        await show(LAPTOP);
        await respond(LAPTOP);
        await show(TABLET);
        await respond(TABLET);

        await show(LAPTOP);
        expect(table()?.textContent).toBe('Laptop 8GB');
        await show(TABLET);
        expect(table()?.textContent).toBe('Tablet 32GB');
    });

    it('clears the selection and the page when the product changes', async () => {
        await show(LAPTOP);
        await respond(LAPTOP);
        await click('select');
        await click('next');
        expect(table()?.dataset).toMatchObject({ selected: '1-1', page: '2' });

        await show(TABLET);
        expect(table()?.dataset).toMatchObject({ selected: '', page: '1' });
        expect(requests.at(-1)).toMatchObject({ productId: TABLET, skip: 0 });
    });

    it('keeps the rows and the selection of the same product while its next page loads', async () => {
        await show(LAPTOP);
        await respond(LAPTOP);
        await click('select');
        await click('next');
        await show(LAPTOP);

        expect(requests.at(-1)).toMatchObject({ productId: LAPTOP, skip: 10 });
        expect(table()?.textContent).toBe('Laptop 8GB');
        expect(table()?.dataset.selected).toBe('1-1');
    });
});
