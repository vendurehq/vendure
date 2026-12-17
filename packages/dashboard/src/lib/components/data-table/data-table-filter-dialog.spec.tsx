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

const waitFor = (assertion: () => void) => act(() => vi.waitFor(assertion, { interval: 5, timeout: 5000 }));

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const textInput = () => dialog()!.querySelector<HTMLInputElement>('input[placeholder]')!;
const operatorPicker = () => dialog()!.querySelector<HTMLElement>('[role="combobox"]')!;
const applied = () => table.getState().columnFilters;

/** The element with this tag or explicit role whose whole text is `text`. */
function queryByText(tagOrRole: string, text: string, parent: ParentNode = document) {
    return [...parent.querySelectorAll<HTMLElement>(`[role="${tagOrRole}"], ${tagOrRole}`)].find(
        el => el.textContent?.trim() === text,
    );
}

function getByText(tagOrRole: string, text: string, parent?: ParentNode) {
    const element = queryByText(tagOrRole, text, parent);
    if (!element) throw new Error(`No ${tagOrRole} with the text ${text}`);
    return element;
}

const filterButton = () => getByText('button', 'Filter');
const chip = (column: string) => getByText('button', `chip ${column}`);
const dialogButton = (text: string) => getByText('button', text, dialog()!) as HTMLButtonElement;

// The dialog moves the focus inside itself once it is open.
const dialogIsReady = () => waitFor(() => expect(dialog()?.contains(document.activeElement)).toBe(true));

async function dialogIsClosed(focused: () => HTMLElement) {
    await waitFor(() => {
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(focused());
    });
}

async function openFromMenu(column: string) {
    await user.click(filterButton());
    await waitFor(() => expect(queryByText('menuitem', column)).toBeDefined());
    await user.click(getByText('menuitem', column));
    await dialogIsReady();
}

async function openFromChip(column: string) {
    await user.click(chip(column));
    await dialogIsReady();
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

// OSS-1938
describe.each(dismissals)('a filter edit dismissed with %s', (_, dismiss) => {
    it('does not reach the next column', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        await dismiss();
        await dialogIsClosed(filterButton);
        expect(onFiltersChange).not.toHaveBeenCalled();

        await openFromMenu('Created At');

        expect(dialog()!.textContent).toContain('Pick a date and time');
        expect(dialogButton('Apply filter').disabled).toBe(true);
    });

    it('does not reach the next column of the same type', async () => {
        await render();
        await openFromMenu('Name');
        await typeValue('Aus');
        await dismiss();
        await dialogIsClosed(filterButton);

        await openFromMenu('Code');

        expect(textInput().value).toBe('');
    });

    it('is gone when the same column opens again', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        await dismiss();
        await dialogIsClosed(filterButton);

        await openFromMenu('Id');

        expect(textInput().value).toBe('');
    });

    it.each<[string, () => Promise<void>, () => HTMLElement]>([
        ['chip', () => openFromChip('name'), () => chip('name')],
        ['menu', () => openFromMenu('Name'), filterButton],
    ])('leaves the applied value when opened from the %s', async (__, open, opener) => {
        const initial = [{ id: 'name', value: { contains: 'Aus' } }];
        await render(initial);
        await open();
        await typeValue('Ger');
        await dismiss();
        await dialogIsClosed(opener);

        await open();

        expect(textInput().value).toBe('Aus');
        expect(onFiltersChange).not.toHaveBeenCalled();
        expect(applied()).toEqual(initial);
    });
});

describe('DataTableFilterDialog', () => {
    it('drops a cancelled edit when the chip opens again before the dialog has closed', async () => {
        // A close animation that does not finish keeps the closing dialog mounted.
        const getAnimations = vi.fn(() => [{ finished: new Promise(() => undefined) }]);
        Object.assign(Element.prototype, { getAnimations });
        try {
            await render([{ id: 'name', value: { contains: 'Aus' } }]);
            await openFromChip('name');
            await typeValue('Ger');
            await user.click(dialogButton('Cancel'));
            expect(dialog()).not.toBeNull();

            await act(async () => chip('name').click());

            await waitFor(() => expect(dialog()?.hasAttribute('data-open')).toBe(true));
            expect(textInput().value).toBe('Aus');
        } finally {
            Reflect.deleteProperty(Element.prototype, 'getAnimations');
        }
    });

    it('cannot apply a cancelled edit to a column without a filter input', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        await user.click(dialogButton('Cancel'));
        await dialogIsClosed(filterButton);

        await openFromMenu('Metadata');

        expect(dialogButton('Apply filter').disabled).toBe(true);
    });

    it('picks an operator with Enter and does not apply the edit', async () => {
        await render();
        await openFromMenu('Id');
        await typeValue('3');
        act(() => operatorPicker().focus());

        await user.keyboard('{Enter}');
        await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('option'));
        await user.keyboard('{ArrowDown}{Enter}');
        await waitFor(() => expect(operatorPicker().getAttribute('aria-expanded')).toBe('false'));

        expect(operatorPicker().textContent).toContain('is not equal to');
        expect(textInput().value).toBe('3');
        await user.click(dialogButton('Cancel'));
        await dialogIsClosed(filterButton);
        expect(onFiltersChange).not.toHaveBeenCalled();
    });

    it('does not apply the edit with the Enter that opens the calendar', async () => {
        await render([{ id: 'createdAt', value: { eq: '2026-12-10T00:00:00.000Z' } }]);
        await openFromChip('createdAt');
        const datePicker = [...dialog()!.querySelectorAll('button')].find(b =>
            b.textContent?.includes('2026'),
        )!;
        act(() => datePicker.focus());

        await user.keyboard('{Enter}');

        await waitFor(() => expect(document.querySelector('[role="grid"]')).not.toBeNull());
        expect(onFiltersChange).not.toHaveBeenCalled();
    });

    it.each<[string, KeyboardEventInit, boolean]>([
        ['confirms an input method composition', { isComposing: true }, false],
        ['another handler has used', {}, true],
    ])('ignores an Enter that %s', async (_, init, prevented) => {
        await render();
        await openFromMenu('Name');
        await typeValue('Aus');
        const input = textInput();
        const prevent = (e: Event) => e.preventDefault();
        if (prevented) input.addEventListener('keydown', prevent);

        act(() => {
            input.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
            );
        });

        expect(onFiltersChange).not.toHaveBeenCalled();
        expect(dialog()?.hasAttribute('data-open')).toBe(true);
    });

    it.each<[string, () => Promise<void>]>([
        ['a click on Apply filter', () => user.click(dialogButton('Apply filter'))],
        [
            'Enter on Apply filter',
            async () => {
                dialogButton('Apply filter').focus();
                await user.keyboard('{Enter}');
            },
        ],
        ['Enter in the field', () => user.type(textInput(), '{Enter}')],
    ])('applies what was typed once with %s after the table renders', async (_, apply) => {
        await render([{ id: 'name', value: { contains: 'Aus' } }]);
        await openFromMenu('Name');
        await typeValue('Ger');
        await act(async () => rerenderTable());
        expect(textInput().value).toBe('Ger');

        await apply();
        await dialogIsClosed(filterButton);

        expect(onFiltersChange).toHaveBeenCalledTimes(1);
        expect(applied()).toEqual([{ id: 'name', value: { contains: 'Ger' } }]);
    });

    it('clears the applied filter', async () => {
        await render([{ id: 'name', value: { contains: 'Aus' } }]);
        await openFromMenu('Name');
        await user.click(dialogButton('Clear filter'));
        await dialogIsClosed(filterButton);

        expect(applied()).toEqual([]);
        await openFromMenu('Name');
        expect(textInput().value).toBe('');
    });
});
