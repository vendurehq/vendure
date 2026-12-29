import { DataTableProvider } from '@/vdb/components/data-table/data-table-context.js';
import { sizeListColumns } from '@/vdb/components/data-table/list-column-sizing.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterContextProvider,
} from '@tanstack/react-router';
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { getByRole } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { type ComponentType, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';

import { Route as ProductVariantListRoute } from '../../_product-variants/product-variants.js';

import { ProductVariantsTable } from './product-variants-table.js';

vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'product-detail' }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: 'GLOBAL' },
        coverage: { global: false, storeIds: [], sellerIds: [] },
        stores: { items: [], totalItems: 1, isLoading: false },
        sellers: { items: [], totalItems: 0 },
    }),
}));
// The table and the list filter by Store in their own scope
vi.mock('@/vdb/components/shared/local-scope-provider.js', async importOriginal => ({
    ...(await importOriginal()),
    LocalScopeProvider: ({ children }: { children: unknown }) => children,
}));
// The list renders outside a route match, where the `store` search param cannot be read
vi.mock('../../../../common/store-search-scope.js', () => ({
    useStoreSearchScope: () => undefined,
    useSetStoreSearch: () => () => undefined,
    useLocalStoreSearch: () => undefined,
}));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({}) }));
vi.mock('@/vdb/hooks/use-owner-column.js', () => ({
    useOwnerColumn: () => ({ customizeColumns: {}, defaultVisibility: {} }),
}));
vi.mock('../../_product-variants/hooks/use-purchasable-variant-filter.js', () => ({
    usePurchasableVariantFilter: () => ({}),
}));

type Variant = { id: string; name: string };

const variants: Variant[] = [
    ...[40, 42, 44, 46].map(size => ({ id: `shoe-${size}`, name: `RunX Running Shoe Size ${size}` })),
    { id: 'laptop-8gb', name: 'Laptop 13 inch 8GB' },
    { id: 'laptop-16gb', name: 'Laptop 13 inch 16GB' },
    { id: 'custom', name: 'Midnight edition UltraLongCustomFinishWithoutSpaces' },
];

// Renders the page's own name column, fitted and in a data table, without fetching the other columns.
function FittedNameCells({ customizeColumns }: { customizeColumns: { name: ColumnDef<Variant> } }) {
    const table = useReactTable({
        data: variants,
        columns: sizeListColumns([{ ...customizeColumns.name, id: 'name' }], {}),
        getCoreRowModel: getCoreRowModel(),
    });
    const cells = table.getRowModel().rows.flatMap(row => row.getVisibleCells());
    return (
        <DataTableProvider
            columnFilters={[]}
            setColumnFilters={vi.fn()}
            searchTerm=""
            setSearchTerm={vi.fn()}
            sorting={[]}
            setSorting={vi.fn()}
        >
            {cells.map(cell => (
                <Fragment key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</Fragment>
            ))}
        </DataTableProvider>
    );
}

vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: FittedNameCells,
}));
vi.mock('@/vdb/framework/page/list-page.js', () => ({ ListPage: FittedNameCells }));

async function renderAt(path: string, routePath: string, page: ReactNode) {
    const root = createRootRoute();
    const route = createRoute({ getParentRoute: () => root, path: routePath });
    const router = createRouter({
        routeTree: root.addChildren([route]),
        history: createMemoryHistory({ initialEntries: [path] }),
    });
    await router.load();
    const container = document.body.appendChild(document.createElement('div'));
    onTestFinished(() => container.remove());
    container.innerHTML = renderToStaticMarkup(
        <RouterContextProvider router={router}>
            <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>{page}</I18nProvider>
        </RouterContextProvider>,
    );
    return container;
}

async function expectWrappingVariantNameLinks(container: HTMLElement) {
    const user = userEvent.setup();
    for (const { id, name } of variants) {
        const link = getByRole(container, 'link', { name });
        expect(link.textContent).toBe(name);
        expect(link.getAttribute('href')).toBe(`/product-variants/${id}`);
        await user.tab();
        expect(document.activeElement).toBe(link);
        expect(link.closest('[data-slot="fit-to-column"]')?.classList).toContain('whitespace-nowrap');
        expect.soft(link.classList, name).toContain('whitespace-normal');
        expect.soft(link.classList, name).toContain('wrap-anywhere');
    }
}

// Single-line cells hid the distinguishing size at the end of each variant name.
it('overrides single-line truncation on each tabbable variant name link in a fitted cell', async () => {
    const container = await renderAt('/products/33', 'products/$id', <ProductVariantsTable productId="33" />);
    await expectWrappingVariantNameLinks(container);
});

// OSS-1995 — the Product Variants list has its own name cell, with the same problem.
it('overrides single-line truncation on each tabbable variant name link in the Product Variants list', async () => {
    // The router plugin code-splits the page, so load it before the synchronous render.
    const ProductVariantList = ProductVariantListRoute.options.component as ComponentType & {
        preload?: () => Promise<void>;
    };
    await ProductVariantList.preload?.();
    const container = await renderAt('/product-variants', 'product-variants', <ProductVariantList />);
    await expectWrappingVariantNameLinks(container);
});
