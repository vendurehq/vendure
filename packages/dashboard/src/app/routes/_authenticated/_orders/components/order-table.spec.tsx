import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { addViewOptionDefaults } from '@/vdb/framework/data-table/data-table-extensions.js';
import { PageBlockContext } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';

import { OrderTable } from './order-table.js';

const state = vi.hoisted(() => ({
    settings: { tableSettings: {} as Record<string, any> },
    visibility: {} as Record<string, boolean>,
    setTableSettings: vi.fn(),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => state }));
vi.mock('@/vdb/components/data-table/use-generated-columns.js', () => ({
    useGeneratedColumns: () => ({
        columns: ['productVariant', 'sku', 'quantity', 'unitPrice', 'custom1'].map(id => ({ id })),
        customFieldColumnNames: ['custom1'],
    }),
}));
vi.mock('@/vdb/components/data-table/data-table.js', () => ({
    DataTable: (props: any) => {
        state.visibility = props.defaultColumnVisibility;
        return null;
    },
}));

i18n.loadAndActivate({ locale: 'en', messages: {} });
function render(visibility: Record<string, boolean>, saved?: Record<string, boolean>) {
    const pageId = 'order-visibility-regression';
    state.settings.tableSettings = saved ? { [pageId]: { columnVisibility: saved } } : {};
    addViewOptionDefaults(pageId, 'order-table', { columnVisibility: visibility });
    renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <PageContext.Provider value={{ pageId }}>
                <PageBlockContext.Provider value={{ blockId: 'order-table', column: 'main' }}>
                    <OrderTable pageId={pageId} order={{ lines: [], currencyCode: 'USD' } as any} />
                </PageBlockContext.Provider>
            </PageContext.Provider>
        </I18nProvider>,
    );
    return state.visibility;
}

// #5768 - extension overrides must preserve the base order table visibility.
it('hides SKU without revealing unlisted columns when no preferences are saved', () => {
    const visibility = render({ sku: false });
    expect(visibility.sku).toBe(false);
    expect(visibility.productVariant).toBe(true);
    expect(visibility.quantity).toBe(true);
    expect(visibility.unitPrice).toBe(false);
    expect(visibility.custom1).toBe(false);
});
it('allows an extension to explicitly show an otherwise hidden column', () => {
    const visibility = render({ sku: false, unitPrice: true });
    expect(visibility.sku).toBe(false);
    expect(visibility.unitPrice).toBe(true);
    expect(visibility.custom1).toBe(false);
});
it('gives saved user visibility precedence over extension defaults', () => {
    const visibility = render({ sku: false, unitPrice: true }, { sku: true, unitPrice: false });
    expect(visibility.sku).toBe(true);
    expect(visibility.unitPrice).toBe(false);
    expect(visibility.custom1).toBe(false);
});
