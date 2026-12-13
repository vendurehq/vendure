import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { addViewOptionDefaults } from '@/vdb/framework/data-table/data-table-extensions.js';
import { PageBlockContext } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';

import { OrderTable, type OrderTableProps } from './order-table.js';

const state = vi.hoisted(() => ({
    settings: { tableSettings: {} as Record<string, { columnVisibility: Record<string, boolean> }> },
    setTableSettings: vi.fn(),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => state }));
vi.mock('@/vdb/hooks/use-channel.js', () => ({ useChannel: () => ({ activeChannel: undefined }) }));
vi.mock('./order-table-totals.js', () => ({ OrderTableTotals: () => null }));

const orderLine = {
    id: '1',
    productVariant: { name: 'Test product', sku: 'TEST-1' },
    quantity: 2,
    unitPrice: 1500,
    customFields: { custom1: 'Test value' },
};

vi.mock('@/vdb/components/data-table/use-generated-columns.js', () => ({
    useGeneratedColumns: () => ({
        columns: [
            {
                id: 'productVariant',
                header: 'Product',
                accessorFn: (line: typeof orderLine) => line.productVariant.name,
            },
            { id: 'sku', header: 'SKU', accessorFn: (line: typeof orderLine) => line.productVariant.sku },
            { id: 'quantity', header: 'Quantity', accessorKey: 'quantity' },
            { id: 'unitPrice', header: 'Unit price', accessorKey: 'unitPrice' },
            {
                id: 'custom1',
                header: 'Custom field',
                accessorFn: (line: typeof orderLine) => line.customFields.custom1,
            },
        ],
        customFieldColumnNames: ['custom1'],
    }),
}));

i18n.loadAndActivate({ locale: 'en', messages: {} });

let nextPageId = 0;

function renderColumnHeaders(visibility: Record<string, boolean>, saved?: Record<string, boolean>) {
    const pageId = `order-visibility-regression-${nextPageId++}`;
    // The table reads these fields and the totals component is mocked.
    const order = { lines: [orderLine], currencyCode: 'USD' } as unknown as OrderTableProps['order'];
    state.settings.tableSettings = saved ? { [pageId]: { columnVisibility: saved } } : {};
    addViewOptionDefaults(pageId, 'order-table', { columnVisibility: visibility });
    const markup = renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <PageContext.Provider value={{ pageId }}>
                <PageBlockContext.Provider value={{ blockId: 'order-table', column: 'main' }}>
                    <OrderTable pageId={pageId} order={order} />
                </PageBlockContext.Provider>
            </PageContext.Provider>
        </I18nProvider>,
    );
    const rendered = new DOMParser().parseFromString(markup, 'text/html');
    return Array.from(rendered.querySelectorAll('thead th'), header => header.textContent?.trim()).sort();
}

// #5768 - extension overrides must preserve the base order table visibility.
it('hides SKU without revealing unlisted columns when no preferences are saved', () => {
    expect(renderColumnHeaders({ sku: false })).toEqual(['Product', 'Quantity']);
});
it('allows an extension to explicitly show an otherwise hidden column', () => {
    expect(renderColumnHeaders({ sku: false, unitPrice: true })).toEqual([
        'Product',
        'Quantity',
        'Unit price',
    ]);
});
it('gives saved user visibility precedence over extension defaults', () => {
    const headers = renderColumnHeaders({ sku: false, unitPrice: true }, { sku: true, unitPrice: false });
    expect(headers).toEqual(['Product', 'Quantity', 'SKU']);
});
