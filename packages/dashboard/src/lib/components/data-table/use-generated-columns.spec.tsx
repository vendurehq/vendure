import {
    defineDashboardExtension,
    executeDashboardExtensionCallbacks,
} from '@/vdb/framework/extension-api/define-dashboard-extension.js';
import { addDisplayComponent } from '@/vdb/framework/extension-api/display-component-extensions.js';
import { PageBlockContext } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CellContext, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { getByRole } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { parse } from 'graphql';
import { act, type ReactNode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { AdditionalColumns } from '../shared/paginated-list-data-table.js';

import { useGeneratedColumns } from './use-generated-columns.js';

vi.mock('virtual:admin-api-schema', () => {
    return import('../../framework/document-introspection/testing-utils.js').then(m => m.getMockSchemaInfo());
});

const apiMutate = vi.hoisted(() => vi.fn());
const localScope = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate: apiMutate } }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => localScope.value }));
vi.mock('@/vdb/hooks/use-paginated-list.js', () => ({
    usePaginatedList: () => ({ refetchPaginatedList: vi.fn() }),
}));
// The row's Delete item, without its confirmation dialog
vi.mock('./data-table-bulk-action-item.js', () => ({
    DataTableBulkActionItem: ({ label, onClick }: { label: ReactNode; onClick: () => void }) => (
        <button type="button" role="menuitem" onClick={onClick}>
            {label}
        </button>
    ),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The display component registry is a module-level Map with no removal API, so an entry
// registered by one test stays visible to every later test. Each test therefore uses its
// own pageId; reusing one would let an earlier registration decide a later result.
const BLOCK_ID = 'test-block';

const PRICE = 1234;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const fields = [
    { name: 'sku', type: 'String', nullable: false, list: false, isPaginatedList: false, isScalar: true },
    { name: 'price', type: 'Int', nullable: false, list: false, isPaginatedList: false, isScalar: true },
];

// Mirrors product-variants-table.tsx, which supplies a `cell` for `price` but not for `sku`.
// That asymmetry is why the documented example works on `sku` and silently fails on `price`.
const customizeColumns = {
    price: { cell: () => <span>core-money-cell</span> },
} as any;

const cellContext = {
    cell: { getValue: () => PRICE },
    column: { id: 'price', columnDef: { meta: {} } },
    row: { original: { sku: 'SKU-1', price: PRICE } },
} as unknown as CellContext<any, any>;

/**
 * Renders one generated column's cell the way TanStack renders it. `flexRender` calls
 * `createElement` for any function cell, so a cell using hooks behaves here as it does in
 * a real table; calling `column.cell(context)` directly would not.
 */
function renderColumnCell(
    pageId: string,
    columnId: string,
    additionalColumns?: AdditionalColumns<any>,
): string {
    return renderCell(generateColumn(pageId, columnId, additionalColumns));
}

function renderCell(column: { cell?: any }, context: CellContext<any, any> = cellContext): string {
    return renderToStaticMarkup(<I18nProvider i18n={i18n}>{flexRender(column.cell, context)}</I18nProvider>);
}

function generateColumn(
    pageId: string,
    columnId: string,
    additionalColumns?: AdditionalColumns<any>,
    columnFields = fields,
): { id?: string; cell?: any; meta?: any } {
    const captured: { columns?: Array<{ id?: string; cell?: any; meta?: any }> } = {};

    function Harness() {
        const { columns } = useGeneratedColumns({
            fields: columnFields,
            customizeColumns,
            additionalColumns,
            includeSelectionColumn: false,
            includeActionsColumn: false,
        });
        captured.columns = columns as any;
        return null;
    }

    renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <PageContext.Provider value={{ pageId }}>
                <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                    <Harness />
                </PageBlockContext.Provider>
            </PageContext.Provider>
        </I18nProvider>,
    );

    const column = captured.columns?.find(c => c.id === columnId);
    if (!column?.cell) {
        throw new Error(`Column "${columnId}" was not generated`);
    }
    return column;
}

describe('useGeneratedColumns display component precedence', () => {
    it('gives precedence to a registered display component over a core-supplied cell function', () => {
        const pageId = 'test-page-registered';

        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'price',
            component: () => <span>registered-display-component</span>,
        });

        expect(renderColumnCell(pageId, 'price')).toBe('<span>registered-display-component</span>');
    });

    it('passes the cell value to a display component that overrides a core-supplied cell', () => {
        const pageId = 'test-page-value';

        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'price',
            component: ({ value }: { value: unknown }) => <span>{`value:${value as number}`}</span>,
        });

        expect(renderColumnCell(pageId, 'price')).toBe(`<span>value:${PRICE}</span>`);
    });

    it('falls back to the core-supplied cell function when no display component is registered', () => {
        expect(renderColumnCell('test-page-unregistered', 'price')).toBe('<span>core-money-cell</span>');
    });

    it('still renders a registered display component on a column with no core-supplied cell', () => {
        const pageId = 'test-page-no-core-cell';

        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'sku',
            component: () => <span>sku-display-component</span>,
        });

        expect(renderColumnCell(pageId, 'sku')).toBe('<span>sku-display-component</span>');
    });

    it('renders the default display component when a column has neither a core cell nor a registration', () => {
        // The default display of an identifier field (sku) is a row-reveal copy chip.
        const markup = renderColumnCell('test-page-default', 'sku');
        expect(markup).toContain('data-slot="id-chip"');
        expect(markup).toContain('data-reveal="row"');
        expect(markup).toContain(`>${PRICE}</span>`);
    });

    it('applies a display component registered through defineDashboardExtension', () => {
        // The route real extensions take. registerDataTableExtensions defaults blockId to
        // 'list-table', so the block has to be named explicitly to target this table.
        const pageId = 'test-page-extension-api';

        defineDashboardExtension({
            dataTables: [
                {
                    pageId,
                    blockId: BLOCK_ID,
                    displayComponents: [{ column: 'price', component: () => <span>via-extension-api</span> }],
                },
            ],
        });
        executeDashboardExtensionCallbacks();

        expect(renderColumnCell(pageId, 'price')).toBe('<span>via-extension-api</span>');
    });

    // #5346 — a column generated before a display component registers must not keep the unregistered renderer
    it('applies a display component registered after the column was generated', () => {
        const pageId = 'test-page-late-registration';

        // Generated while nothing is registered, then reused as a memoised column would be.
        const column = generateColumn(pageId, 'price');
        expect(renderCell(column)).toBe('<span>core-money-cell</span>');

        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'price',
            component: () => <span>late-registered</span>,
        });

        expect(renderCell(column)).toBe('<span>late-registered</span>');
    });
});

describe('useGeneratedColumns meta for the loading cells', () => {
    it('says which columns have a cell of their own, and the key of the display component of each', () => {
        const pageId = 'test-page-meta';
        expect(generateColumn(pageId, 'price').meta).toMatchObject({
            hasCustomCell: true,
            displayComponentId: `${pageId}_${BLOCK_ID}_price`,
        });
        const { meta } = generateColumn(pageId, 'sku');
        expect(meta).toMatchObject({ displayComponentId: `${pageId}_${BLOCK_ID}_sku` });
        expect(meta).not.toHaveProperty('hasCustomCell');
    });
});

describe('useGeneratedColumns empty cells', () => {
    function renderEmptyCell(name: string, type: string): string {
        const field = { name, type, nullable: true, list: false, isPaginatedList: false, isScalar: false };
        const context = {
            cell: { getValue: () => null },
            column: { id: name, columnDef: { meta: {} } },
            row: { original: { [name]: null } },
        } as unknown as CellContext<any, any>;
        return renderCell(generateColumn('test-page-empty', name, undefined, [field]), context);
    }

    // OSS-1636 — a row without an image shows the thumbnail-sized placeholder
    it('renders the image placeholder for an Asset field without a value', () => {
        const markup = renderEmptyCell('featuredAsset', 'Asset');
        expect(markup).toContain('lucide-image');
        expect(markup).toContain('width:50px;height:50px');
    });

    it('keeps the two lines of a date without a value, with nothing to read', () => {
        const markup = renderEmptyCell('startsAt', 'DateTime');
        expect(markup.match(/h-lh/g)).toHaveLength(2);
        expect(markup).toContain('aria-hidden="true"');
        expect(markup.replace(/<[^>]*>/g, '')).toBe('');
    });

    it('leaves the cell of any other field without a value blank', () => {
        expect(renderEmptyCell('description', 'String')).toBe('');
    });
});

describe('useGeneratedColumns custom field columns', () => {
    // #5346 — a display component over a custom-field column's core cell must get the value
    // from row.original.customFields, as CellWrapper does for columns without a core cell
    it('passes the custom field value to a display component that overrides a core-supplied cell', () => {
        const pageId = 'test-page-custom-field-value';
        const captured: { columns?: Array<{ id?: string; cell?: any; meta?: any }> } = {};

        function Harness() {
            const { columns } = useGeneratedColumns({
                fields: [
                    {
                        name: 'customFields',
                        type: 'ProductCustomFields',
                        nullable: true,
                        list: false,
                        isPaginatedList: false,
                        isScalar: false,
                    },
                ],
                customizeColumns: { custom1: { cell: () => <span>core-custom-field-cell</span> } } as any,
                includeSelectionColumn: false,
                includeActionsColumn: false,
            });
            captured.columns = columns as any;
            return null;
        }

        renderToStaticMarkup(
            <I18nProvider i18n={i18n}>
                <PageContext.Provider value={{ pageId }}>
                    <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                        <Harness />
                    </PageBlockContext.Provider>
                </PageContext.Provider>
            </I18nProvider>,
        );

        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'custom1',
            component: ({ value }) => <span>{`value:${value as string}`}</span>,
        });

        const column = captured.columns?.find(c => c.id === 'custom1');
        if (!column) {
            throw new Error('Column "custom1" was not generated');
        }
        expect(column.meta?.isCustomField).toBe(true);
        // A custom field is not a property of the row itself, so the accessor yields undefined.
        const customFieldContext = {
            cell: { getValue: () => undefined },
            column: { id: column.id, columnDef: column },
            row: { original: { customFields: { custom1: 'custom-field-value' } } },
        } as unknown as CellContext<any, any>;
        expect(renderCell(column, customFieldContext)).toBe('<span>value:custom-field-value</span>');
    });
});

describe('useGeneratedColumns additionalColumns', () => {
    const additionalColumns: AdditionalColumns<any> = {
        inventoryStatus: { cell: () => <span>additional-column-cell</span> },
    };

    it('gives precedence to a registered display component over an additional column cell', () => {
        const pageId = 'test-page-additional-column-registered';

        // An additional column id is usually not a field on the row, so a real component
        // reads `row.original` rather than `value`.
        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'inventoryStatus',
            component: ({ row }: CellContext<any, any>) => (
                <span>{`registered-additional-column-display-component:${row.original.sku as string}`}</span>
            ),
        });

        expect(renderColumnCell(pageId, 'inventoryStatus', additionalColumns)).toBe(
            '<span>registered-additional-column-display-component:SKU-1</span>',
        );
    });

    it('falls back to the additional column cell when no display component is registered', () => {
        expect(
            renderColumnCell(
                'test-page-additional-column-unregistered',
                'inventoryStatus',
                additionalColumns,
            ),
        ).toBe('<span>additional-column-cell</span>');
    });

    // #5346 — an additional column without a cell must pick up a display component registered later
    it('applies a display component registered after an additional column without a cell was generated', () => {
        const pageId = 'test-page-additional-column-late-registration';
        const column = generateColumn(pageId, 'skuLabel', {
            skuLabel: { accessorFn: (row: any) => row.sku },
        } as any);
        const skuLabelContext = { ...cellContext, renderValue: () => 'SKU-1' } as unknown as CellContext<
            any,
            any
        >;
        expect(renderCell(column, skuLabelContext)).toBe('SKU-1');

        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'skuLabel',
            component: () => <span>late-registered</span>,
        });

        expect(renderCell(column, skuLabelContext)).toBe('<span>late-registered</span>');
    });
});

/**
 * Mounts a real TanStack table over the generated columns and returns a `render` that
 * re-renders it. Each render passes a new `customizeColumns` object holding the same `cell`,
 * which forces the column memo to recompute while the cell itself stays referentially stable.
 */
function mountGeneratedTable(
    pageId: string,
    cell: () => ReactNode,
    additionalColumns?: AdditionalColumns<any>,
) {
    function Table() {
        const { columns } = useGeneratedColumns({
            fields,
            customizeColumns: { price: { cell } } as any,
            additionalColumns,
            includeSelectionColumn: false,
            includeActionsColumn: false,
        });
        const table = useReactTable({
            data: [{ sku: 'SKU-1', price: PRICE }],
            columns: columns as any,
            getCoreRowModel: getCoreRowModel(),
        });
        return (
            <>
                {table
                    .getRowModel()
                    .rows.flatMap(row =>
                        row
                            .getVisibleCells()
                            .map(tableCell => (
                                <span key={tableCell.id}>
                                    {flexRender(tableCell.column.columnDef.cell, tableCell.getContext())}
                                </span>
                            )),
                    )}
            </>
        );
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    const render = () =>
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <PageContext.Provider value={{ pageId }}>
                        <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                            <Table />
                        </PageBlockContext.Provider>
                    </PageContext.Provider>
                </I18nProvider>,
            ),
        );
    return { container, render, unmount: () => act(() => root.unmount()) };
}

describe('useGeneratedColumns mounted table', () => {
    // #5346 — render-time lookup must not remount a stable cell when columns regenerate (see #4064)
    it('does not remount a stable custom cell when the columns are regenerated', () => {
        let mounts = 0;
        function StatefulCell() {
            useEffect(() => {
                mounts++;
            }, []);
            return <span>stateful</span>;
        }

        const table = mountGeneratedTable('test-page-stable-cell', StatefulCell);
        table.render();
        table.render();
        table.render();

        expect(table.container.textContent).toBe('SKU-1stateful');
        expect(mounts).toBe(1);
        table.unmount();
    });

    // #5346 — the case an extension author actually hits: a stateful display component is
    // registered, so the registered branch of the wrapper renders on every pass. The wrapper
    // is cached per cell and key, so the component must stay mounted across regenerations.
    it('does not remount a registered stateful display component when the columns are regenerated', () => {
        const pageId = 'test-page-stable-registered-display';
        let mounts = 0;
        function StatefulDisplay() {
            useEffect(() => {
                mounts++;
            }, []);
            return <span>registered-stateful</span>;
        }
        addDisplayComponent({
            pageId,
            blockId: BLOCK_ID,
            field: 'price',
            component: StatefulDisplay,
        });

        function StableCell() {
            return <span>core-money-cell</span>;
        }

        const table = mountGeneratedTable(pageId, StableCell);
        table.render();
        table.render();
        table.render();

        expect(table.container.textContent).toBe('SKU-1registered-stateful');
        expect(mounts).toBe(1);
        table.unmount();
    });

    // #5346 — a string cell on an additional column takes the uncached branch of the wrapper,
    // and a registered stateful component under it must survive regeneration as well
    it('does not remount a registered display component over a string cell when the columns are regenerated', () => {
        const pageId = 'test-page-stable-string-cell';
        let mounts = 0;
        function StatefulDisplay() {
            useEffect(() => {
                mounts++;
            }, []);
            return <span>registered-over-string</span>;
        }
        addDisplayComponent({ pageId, blockId: BLOCK_ID, field: 'label', component: StatefulDisplay });

        const table = mountGeneratedTable(pageId, () => null, { label: { cell: 'static-label' } });
        table.render();
        table.render();
        table.render();

        expect(table.container.textContent).toBe('SKU-1registered-over-string');
        expect(mounts).toBe(1);
        table.unmount();
    });

    // #5346 — additional columns without a cell use a copy of TanStack's default cell inside a
    // page block, so pin it to TanStack's own output, which applies outside a page block
    it('renders an additional column without a cell the same as the TanStack default', () => {
        const additionalColumns: AdditionalColumns<any> = {
            yes: { accessorFn: () => true },
            no: { accessorFn: () => false },
            zero: { accessorFn: () => 0 },
            empty: { accessorFn: () => null },
            text: { accessorFn: () => 'text' },
        } as any;
        const insideBlock = mountGeneratedTable('test-page-default-cell', () => null, additionalColumns);
        const noRegistryKey = mountGeneratedTable('', () => null, additionalColumns);
        insideBlock.render();
        noRegistryKey.render();

        // The sku column renders a copy chip, whose React-generated ids differ between two mounts.
        const withoutIds = (html: string) => html.replace(/ (id|aria-[a-z]+)="[^"]*"/g, '');
        expect(withoutIds(insideBlock.container.innerHTML)).toBe(
            withoutIds(noRegistryKey.container.innerHTML),
        );
        expect(insideBlock.container.textContent).toBe('SKU-1truefalse0text');
        insideBlock.unmount();
        noRegistryKey.unmount();
    });
});

// OSS-2112 — a touch screen has no hover, so the selection checkboxes must show without one
it('shows the selection checkboxes on a device without hover', () => {
    function SelectionColumn() {
        const { columns } = useGeneratedColumns({ fields: [], includeActionsColumn: false });
        const column = columns.find(c => c.id === 'selection')!;
        const table = { getIsAllPageRowsSelected: () => false, getIsSomePageRowsSelected: () => false };
        const row = { getIsSelected: () => false, getCanSelect: () => true };
        return (
            <>
                <div>{flexRender(column.header, { table } as any)}</div>
                <div>{flexRender(column.cell, { row } as any)}</div>
            </>
        );
    }
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <PageContext.Provider value={{ pageId: 'test-selection-without-hover' }}>
                <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                    <SelectionColumn />
                </PageBlockContext.Provider>
            </PageContext.Provider>
        </I18nProvider>,
    );

    expect(getByRole(container, 'checkbox', { name: 'Select all rows' }).classList).toContain(
        '[@media(hover:none)]:opacity-100',
    );
    expect(getByRole(container, 'checkbox', { name: 'Select row' }).classList).toContain(
        'not-data-disabled:[@media(hover:none)]:opacity-100',
    );
});

// #5853 — shared row-action triggers must have a screen-reader name.
it('gives the row actions button an accessible name', async () => {
    function ActionsCell() {
        const { columns } = useGeneratedColumns({
            fields: [],
            rowActions: [{ label: 'Edit', onClick: () => undefined }],
            includeSelectionColumn: false,
        });
        const column = columns.find(c => c.id === 'actions')!;
        return <>{flexRender(column.cell, cellContext)}</>;
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <PageContext.Provider value={{ pageId: 'test-actions-accessibility' }}>
                        <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                            <ActionsCell />
                        </PageBlockContext.Provider>
                    </PageContext.Provider>
                </I18nProvider>,
            );
        });

        expect(getByRole(container, 'button', { name: 'Row actions', exact: true })).toBeTruthy();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

// OSS-2005 — a row of a list in a page's scope is deleted in that scope, which the list reads
it("deletes a row in the page's scope", async () => {
    // jsdom has no CSS.escape or PointerEvent, which the design system's menu uses
    globalThis.CSS ??= {} as typeof CSS;
    CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);
    globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;
    localScope.value = { requestHeaders: { 'vendure-store': '2' }, queryKey: 'local-scope:STORE:2::' };
    apiMutate.mockResolvedValue({ deleteProduct: { result: 'DELETED', message: '' } });
    const deleteMutation = parse(
        'mutation DeleteProduct($id: ID!) { deleteProduct(id: $id) { result message } }',
    ) as any;

    function ActionsCell() {
        const { columns } = useGeneratedColumns({
            fields: [],
            deleteMutation,
            includeSelectionColumn: false,
        });
        const column = columns.find(c => c.id === 'actions')!;
        return (
            <>{flexRender(column.cell, { ...cellContext, row: { id: '0', original: { id: '7' } } } as any)}</>
        );
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const user = userEvent.setup();
    try {
        await act(async () => {
            root.render(
                <QueryClientProvider client={new QueryClient()}>
                    <I18nProvider i18n={i18n}>
                        <PageContext.Provider value={{ pageId: 'test-delete-in-page-scope' }}>
                            <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                                <ActionsCell />
                            </PageBlockContext.Provider>
                        </PageContext.Provider>
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        await user.click(getByRole(container, 'button', { name: 'Row actions', exact: true }));
        // The menu finishes opening in animation frames
        for (let i = 0; i < 5; i++) {
            await act(() => new Promise(resolve => setTimeout(resolve, 20)));
        }
        const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            element => element.textContent === 'Delete',
        );
        await user.click(item!);
        await act(() => vi.waitFor(() => expect(apiMutate).toHaveBeenCalled()));

        expect(apiMutate).toHaveBeenCalledWith(deleteMutation, { id: '7' }, { 'vendure-store': '2' });
    } finally {
        localScope.value = undefined;
        await act(async () => root.unmount());
        container.remove();
    }
});
