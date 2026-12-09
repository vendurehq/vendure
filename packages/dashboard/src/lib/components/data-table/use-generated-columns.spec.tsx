import { addAdditionalColumns } from '@/vdb/framework/data-table/data-table-extensions.js';
import { includeOnlySelectedListFields } from '@/vdb/framework/document-introspection/include-only-selected-list-fields.js';
import {
    defineDashboardExtension,
    executeDashboardExtensionCallbacks,
} from '@/vdb/framework/extension-api/define-dashboard-extension.js';
import { addDisplayComponent } from '@/vdb/framework/extension-api/display-component-extensions.js';
import { PageBlockContext } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { CellContext, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { getByRole } from '@testing-library/dom';
import { parse, print } from 'graphql';
import { act, type ReactNode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { AdditionalColumns } from '../shared/paginated-list-data-table.js';
import { useGeneratedColumns } from './use-generated-columns.js';

vi.mock('virtual:admin-api-schema', () => {
    return import('../../framework/document-introspection/testing-utils.js').then(m => m.getMockSchemaInfo());
});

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
    regenerate = true,
): string {
    return renderCell(generateColumn(pageId, columnId, additionalColumns, regenerate));
}

function renderCell(column: { cell?: any }, context: CellContext<any, any> = cellContext): string {
    return renderToStaticMarkup(<>{flexRender(column.cell, context)}</>);
}

function generateColumn(
    pageId: string,
    columnId: string,
    additionalColumns?: AdditionalColumns<any>,
    regenerate = true,
): { id?: string; cell?: any } {
    const captured: { columns?: Array<{ id?: string; cell?: any }> } = {};

    function Harness() {
        const { columns } = useGeneratedColumns({
            fields,
            customizeColumns: regenerate ? { ...customizeColumns } : customizeColumns,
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

    expect(captured.columns?.filter(c => c.id === columnId)).toHaveLength(1);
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
        expect(renderColumnCell('test-page-default', 'sku')).toBe(String(PRICE));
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
            component: ({ value }: { value: unknown }) => <span>{`value:${value as string}`}</span>,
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
    it('preserves replacement metadata through query pruning and rendered data', () => {
        const pageId = 'replacement-custom-field';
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
                additionalColumns: {
                    custom1: { cell: () => 'replacement', meta: { isCustomField: false } },
                } as any,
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
            component: ({ value }: { value: unknown }) => <span>{`value:${value as string}`}</span>,
        });

        const column = captured.columns?.find(c => c.id === 'custom1');
        if (!column) {
            throw new Error('Column "custom1" was not generated');
        }
        expect(column.meta?.isCustomField).toBe(true);
        expect(column.meta?.fieldInfo).toMatchObject({ name: 'custom1' });
        const query = includeOnlySelectedListFields(
            parse('query { products { items { id name customFields { custom1 } } totalItems } }'),
            [{ name: column.id!, isCustomField: column.meta?.isCustomField, dependencies: [] }],
        );
        expect(print(query)).toContain('customFields');
        expect(print(query)).toContain('custom1');
        expect(print(query)).not.toMatch(/\bname\b/);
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

    // #5768 — additional columns can render computed values that are nested on a relation
    it('renders a value computed from nested relation data through an additional column cell', () => {
        const pageId = 'test-page-additional-column-nested-cell';
        const column = generateColumn(pageId, 'variantSku', {
            variantSku: {
                cell: ({ row }: { row: { original: { productVariant?: { sku: string } } } }) =>
                    row.original.productVariant?.sku,
            },
        } as any);
        const context = {
            ...cellContext,
            row: { original: { productVariant: { sku: 'SKU-1' } } },
        } as unknown as CellContext<any, any>;
        expect(renderCell(column, context)).toBe('SKU-1');
    });

    // #5768 - extensions can customize built-in additional columns.
    it('lets an extension override a built-in additional column', () => {
        const pageId = 'test-additional-precedence';
        defineDashboardExtension({
            dataTables: [
                {
                    pageId,
                    blockId: BLOCK_ID,
                    additionalColumns: { inventoryStatus: { cell: () => <span>extension</span> } },
                },
            ],
        });
        executeDashboardExtensionCallbacks();
        expect(
            renderColumnCell(pageId, 'inventoryStatus', {
                inventoryStatus: { cell: () => <span>built-in</span> },
            } as any),
        ).toBe('<span>extension</span>');
    });

    it('replaces a query-generated column with an additional column of the same id', () => {
        expect(
            renderColumnCell('collision-5768', 'sku', {
                sku: { cell: () => 'override' },
            } as AdditionalColumns<any>),
        ).toBe('override');
    });

    it('applies an additional column registered via the extension API', () => {
        const pageId = 'test-page-additional-column-via-extension-api';

        defineDashboardExtension({
            dataTables: [
                {
                    pageId,
                    blockId: BLOCK_ID,
                    additionalColumns: {
                        inventoryStatus: {
                            cell: () => <span>via-extension-api-additional-column</span>,
                        },
                    },
                },
            ],
        });
        executeDashboardExtensionCallbacks();

        expect(renderColumnCell(pageId, 'inventoryStatus')).toBe(
            '<span>via-extension-api-additional-column</span>',
        );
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
    regenerate = true,
) {
    const customizeColumns = { price: { cell } } as any;
    function Table() {
        const { columns } = useGeneratedColumns({
            fields,
            customizeColumns: regenerate ? { ...customizeColumns } : customizeColumns,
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
    it('uses an updated extension registration on the next render', () => {
        const pageId = 'updated-columns-5768';
        addAdditionalColumns(pageId, BLOCK_ID, { reference: { cell: () => 'first' } });
        const table = mountGeneratedTable(pageId, () => 'price', undefined, false);
        table.render();
        expect(table.container.textContent).toContain('first');
        addAdditionalColumns(pageId, BLOCK_ID, { reference: { cell: () => 'second' } });
        table.render();
        expect(table.container.textContent).toContain('second');
        expect(table.container.textContent).not.toContain('first');
        table.unmount();
    });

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

        expect(insideBlock.container.innerHTML).toBe(noRegistryKey.container.innerHTML);
        expect(insideBlock.container.textContent).toBe('SKU-1truefalse0text');
        insideBlock.unmount();
        noRegistryKey.unmount();
    });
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

        expect(getByRole(container, 'button', { name: /^Actions$/ })).toBeTruthy();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

describe('built-in ID collisions', () => {
    it.each([true, false])('retains exactly one column per ID with built-ins active=%s', active => {
        let captured: any[] = [];
        function Harness() {
            captured = useGeneratedColumns({
                fields,
                additionalColumns: {
                    selection: { cell: () => <span>extension-selection</span> },
                    actions: { cell: () => <span>extension-actions</span> },
                },
                includeSelectionColumn: active,
                includeActionsColumn: active,
                rowActions: active ? [] : undefined,
            }).columns;
            return null;
        }
        renderToStaticMarkup(
            <I18nProvider i18n={i18n}>
                <PageContext.Provider value={{ pageId: `collision-${active}` }}>
                    <PageBlockContext.Provider value={{ blockId: BLOCK_ID, column: 'main' }}>
                        <Harness />
                    </PageBlockContext.Provider>
                </PageContext.Provider>
            </I18nProvider>,
        );
        for (const id of ['selection', 'actions']) {
            const matching = captured.filter(column => column.id === id);
            expect(matching).toHaveLength(1);
            if (!active) expect(renderCell(matching[0])).toBe(`<span>extension-${id}</span>`);
        }
    });
});
