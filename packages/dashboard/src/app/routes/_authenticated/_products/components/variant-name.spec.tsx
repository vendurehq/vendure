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
import { Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';

import { ProductVariantsTable } from './product-variants-table.js';

vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'product-detail' }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: { kind: 'GLOBAL' } }) }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({}) }));

const variants = [
    ...[40, 42, 44, 46].map(size => ({ id: `shoe-${size}`, name: `RunX Running Shoe Size ${size}` })),
    { id: 'laptop-8gb', name: 'Laptop 13 inch 8GB' },
    { id: 'laptop-16gb', name: 'Laptop 13 inch 16GB' },
    { id: 'custom', name: 'Midnight edition UltraLongCustomFinishWithoutSpaces' },
];

type Variant = (typeof variants)[number];

// Keep the list's fitted cell and row link without fetching the other columns.
vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: ({ customizeColumns }: { customizeColumns: { name: ColumnDef<Variant> } }) => {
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
                    <Fragment key={cell.id}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </Fragment>
                ))}
            </DataTableProvider>
        );
    },
}));

// Single-line cells hid the distinguishing size at the end of each variant name.
it('overrides single-line truncation on each tabbable variant name link in a fitted cell', async () => {
    const root = createRootRoute();
    const product = createRoute({ getParentRoute: () => root, path: 'products/$id' });
    const router = createRouter({
        routeTree: root.addChildren([product]),
        history: createMemoryHistory({ initialEntries: ['/products/33'] }),
    });
    await router.load();
    const user = userEvent.setup();
    const container = document.body.appendChild(document.createElement('div'));
    onTestFinished(() => container.remove());
    container.innerHTML = renderToStaticMarkup(
        <RouterContextProvider router={router}>
            <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                <ProductVariantsTable productId="33" />
            </I18nProvider>
        </RouterContextProvider>,
    );

    for (const { id, name } of variants) {
        const link = getByRole(container, 'link', { name });
        expect(link.textContent).toBe(name);
        expect(link.getAttribute('href')).toBe(`/product-variants/${id}`);
        await user.tab();
        expect(document.activeElement).toBe(link);
        expect(link.closest('[data-slot="fit-to-column"]')?.classList).toContain('truncate');
        expect.soft(link.classList, name).toContain('whitespace-normal');
        expect.soft(link.classList, name).toContain('wrap-anywhere');
    }
});
