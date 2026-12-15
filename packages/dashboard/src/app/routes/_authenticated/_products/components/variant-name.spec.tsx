import { DataTableProvider } from '@/vdb/components/data-table/data-table-context.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterContextProvider,
} from '@tanstack/react-router';
import { getByRole } from '@testing-library/dom';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { ProductVariantsTable } from './product-variants-table.js';

vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'product-detail' }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: { kind: 'GLOBAL' } }) }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({}) }));

const variants = [
    ...[40, 42, 44, 46].map(size => ({ id: `shoe-${size}`, name: `RunX Running Shoe Size ${size}` })),
    { id: 'laptop', name: 'Laptop 13 inch 8GB' },
    { id: 'custom', name: 'Midnight edition UltraLongCustomFinishWithoutSpaces' },
];

type NameCell = ComponentType<{ row: { original: (typeof variants)[number] } }>;

// Render the table's own name cell and row link without fetching the other columns.
vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: ({ customizeColumns }: { customizeColumns: { name: { cell: NameCell } } }) => {
        const Cell = customizeColumns.name.cell;
        return (
            <DataTableProvider
                columnFilters={[]}
                setColumnFilters={vi.fn()}
                searchTerm=""
                setSearchTerm={vi.fn()}
                sorting={[]}
                setSorting={vi.fn()}
            >
                {variants.map(original => (
                    <Cell key={original.id} row={{ original }} />
                ))}
            </DataTableProvider>
        );
    },
}));

// Single-line cells hid the distinguishing size at the end of each variant name.
it('lets full variant names wrap on their keyboard-accessible detail links', async () => {
    const root = createRootRoute();
    const product = createRoute({ getParentRoute: () => root, path: 'products/$id' });
    const router = createRouter({
        routeTree: root.addChildren([product]),
        history: createMemoryHistory({ initialEntries: ['/products/33'] }),
    });
    await router.load();
    const container = document.createElement('div');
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
        expect(link.tabIndex).toBe(0);
        // jsdom has no layout. The link needs to override the cell's inherited nowrap.
        expect(link.classList).toContain('whitespace-normal');
        expect(link.classList).toContain('wrap-anywhere');
    }
});
