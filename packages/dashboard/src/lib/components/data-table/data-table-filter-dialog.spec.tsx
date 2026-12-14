import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { type ColumnFiltersState, getCoreRowModel, type Table, useReactTable } from '@tanstack/react-table';
import userEvent from '@testing-library/user-event';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddFilterMenu } from './add-filter-menu.js';
import { DataTableFilterEditor } from './data-table-filter-editor.js';

vi.mock('virtual:admin-api-schema', () => {
    return import('../../framework/document-introspection/testing-utils.js').then(m => m.getMockSchemaInfo());
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no CSS.escape, which the design system's popup alignment uses.
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);
// jsdom has no PointerEvent, which Base UI creates for keyboard presses on menu items.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const columns = [
    { id: 'id', meta: { fieldInfo: { type: 'ID' } } },
    { id: 'createdAt', meta: { fieldInfo: { type: 'DateTime' } } },
    { id: 'name', meta: { fieldInfo: { type: 'String' } } },
    { id: 'code', meta: { fieldInfo: { type: 'String' } } },
    // A scalar without a filter input of its own.
    { id: 'metadata', meta: { fieldInfo: { type: 'JSON' } } },
].map(column => ({ ...column, accessorFn: () => null, enableColumnFilter: true }));

const onFiltersChange = vi.fn();
let table: Table<unknown>;
let rerenderTable: () => void;

// The Filter menu and one chip per applied filter, as the list pages have.
function Filters({ initial = [] }: Readonly<{ initial?: ColumnFiltersState }>) {
    const [filters, setFilters] = useState(initial);
    const [, setRenderCount] = useState(0);
    const [openChip, setOpenChip] = useState<string | null>(null);
    // New objects with the same content, as a list gets when it reads its filters from the URL.
    rerenderTable = () => {
        setFilters(current => structuredClone(current));
        setRenderCount(count => count + 1);
    };
    table = useReactTable({
        data: [],
        columns,
        state: { columnFilters: filters },
        onColumnFiltersChange: update => {
            onFiltersChange();
            setFilters(update);
        },
        getCoreRowModel: getCoreRowModel(),
        manualFiltering: true,
    });
    return (
        <>
            <AddFilterMenu columns={table.getAllColumns()} />
            {filters.map(filter => (
                <div key={filter.id}>
                    <button onClick={() => setOpenChip(filter.id)}>{`chip ${filter.id}`}</button>
                    <DataTableFilterEditor
                        column={table.getColumn(filter.id)}
                        open={openChip === filter.id}
                        onOpenChange={open => setOpenChip(open ? filter.id : null)}
                    />
                </div>
            ))}
        </>
    );
}

let container: HTMLDivElement;
let root: Root;
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
    onFiltersChange.mockClear();
    user = userEvent.setup();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

async function render(initial?: ColumnFiltersState) {
    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <Filters initial={initial} />
            </I18nProvider>,
        ),
    );
}

// Base UI moves the focus and finishes popup transitions in animation frames.
async function settle() {
    for (let i = 0; i < 5; i++) {
        await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    }
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const textInput = () => dialog()!.querySelector<HTMLInputElement>('input[placeholder]')!;
const applied = () => table.getState().columnFilters;

function byRole(role: string, name: string, parent: ParentNode = document) {
    const element = [...parent.querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
        el => el.textContent?.trim() === name,
    );
    if (!element) throw new Error(`No ${role} named ${name}`);
    return element;
}

const dialogButton = (name: string) => byRole('button', name, dialog()!) as HTMLButtonElement;

async function press(element: HTMLElement) {
    await user.click(element);
    await settle();
}

async function openFromMenu(column: string) {
    await press(byRole('button', 'Filter'));
    await press(byRole('menuitem', column));
    expect(dialog()).not.toBeNull();
}

async function typeValue(value: string) {
    await user.clear(textInput());
    await user.type(textInput(), value);
}

const dismissals: Array<[string, () => Promise<void>]> = [
    ['Cancel', () => user.click(dialogButton('Cancel'))],
    ['Escape', () => user.keyboard('{Escape}')],
    [
        'Enter on the Cancel button',
        async () => {
            dialogButton('Cancel').focus();
            await user.keyboard('{Enter}');
        },
    ],
];

async function dismiss(action: () => Promise<void>) {
    await action();
    await settle();
    expect(dialog()).toBeNull();
}

// OSS-1938
describe.each(dismissals)('a filter edit dismissed with %s', (_, action) => {
    it('does not reach the next column', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        await dismiss(action);
        expect(onFiltersChange).not.toHaveBeenCalled();

        await openFromMenu('Created At');

        expect(dialog()!.textContent).toContain('Pick a date and time');
        expect(dialogButton('Apply filter').disabled).toBe(true);
    });

    it('does not reach the next column of the same type', async () => {
        await render();
        await openFromMenu('Name');
        await typeValue('Aus');
        await dismiss(action);

        await openFromMenu('Code');

        expect(textInput().value).toBe('');
    });

    it('is gone when the same column opens again', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        await dismiss(action);

        await openFromMenu('Id');

        expect(textInput().value).toBe('');
    });

    it('leaves the applied value, from the chip and from the menu', async () => {
        const initial = [{ id: 'name', value: { contains: 'Aus' } }];
        await render(initial);
        await press(byRole('button', 'chip name'));
        await typeValue('Ger');
        await dismiss(action);
        expect(document.activeElement).toBe(byRole('button', 'chip name'));

        await press(byRole('button', 'chip name'));
        expect(textInput().value).toBe('Aus');
        await dismiss(action);

        await openFromMenu('Name');
        await typeValue('Ger');
        await dismiss(action);
        await openFromMenu('Name');
        expect(textInput().value).toBe('Aus');

        expect(onFiltersChange).not.toHaveBeenCalled();
        expect(applied()).toEqual(initial);
    });
});

describe('DataTableFilterDialog', () => {
    it('cannot apply a cancelled edit to a column without a filter input', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        await dismiss(() => user.click(dialogButton('Cancel')));

        await openFromMenu('Metadata');

        expect(dialogButton('Apply filter').disabled).toBe(true);
    });

    it.each(['Apply filter', 'Enter'])(
        'applies what was typed with %s after the table renders',
        async how => {
            await render([{ id: 'name', value: { contains: 'Aus' } }]);
            await openFromMenu('Name');
            await typeValue('Ger');
            await act(async () => rerenderTable());
            expect(textInput().value).toBe('Ger');

            if (how === 'Enter') {
                await user.type(textInput(), '{Enter}');
            } else {
                await user.click(dialogButton('Apply filter'));
            }
            await settle();

            expect(dialog()).toBeNull();
            expect(applied()).toEqual([{ id: 'name', value: { contains: 'Ger' } }]);
            expect(document.activeElement).toBe(byRole('button', 'Filter'));
        },
    );

    it('clears the applied filter', async () => {
        await render([{ id: 'name', value: { contains: 'Aus' } }]);
        await openFromMenu('Name');
        await press(dialogButton('Clear filter'));

        expect(applied()).toEqual([]);
        await openFromMenu('Name');
        expect(textInput().value).toBe('');
    });
});
