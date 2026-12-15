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
import { type ComponentType, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';

import { Route } from './product-variants.js';

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: { kind: 'GLOBAL' } }) }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({}) }));
vi.mock('@/vdb/hooks/use-owner-column.js', () => ({
    useOwnerColumn: () => ({ customizeColumns: {}, defaultVisibility: {} }),
}));
vi.mock('./hooks/use-purchasable-variant-filter.js', () => ({
    usePurchasableVariantFilter: () => ({}),
}));

const variants = [
    ...[40, 42, 44, 46].map(size => ({ id: `shoe-${size}`, name: `RunX Running Shoe Size ${size}` })),
    { id: 'laptop-8gb', name: 'Laptop 13 inch 8GB' },
    { id: 'custom', name: 'Midnight edition UltraLongCustomFinishWithoutSpaces' },
];

type Variant = (typeof variants)[number];

// Keep the route's own name column, fitted and in a data table, without fetching the list.
vi.mock('@/vdb/framework/page/list-page.js', () => ({
    ListPage: ({ customizeColumns }: { customizeColumns: { name: ColumnDef<Variant> } }) => {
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

// OSS-1995 — single-line cells hid the distinguishing size at the end of each variant name.
it('overrides single-line truncation on each tabbable variant name link in the list', async () => {
    const root = createRootRoute();
    const list = createRoute({ getParentRoute: () => root, path: 'product-variants' });
    const router = createRouter({
        routeTree: root.addChildren([list]),
        history: createMemoryHistory({ initialEntries: ['/product-variants'] }),
    });
    await router.load();
    // The router plugin code-splits the page, so load it before the synchronous render.
    const ProductVariantList = Route.options.component as ComponentType & { preload?: () => Promise<void> };
    await ProductVariantList.preload?.();
    const user = userEvent.setup();
    const container = document.body.appendChild(document.createElement('div'));
    onTestFinished(() => container.remove());
    container.innerHTML = renderToStaticMarkup(
        <RouterContextProvider router={router}>
            <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                <ProductVariantList />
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
