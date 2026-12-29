import { useDataTableContext } from '@/vdb/hooks/use-data-table-context.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import type { ColumnFiltersState } from '@tanstack/react-table';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataTable } from './data-table.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({}) }));
vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'list' }) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({ settings: {} }) }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-dynamic-translations.js', () => ({
    useDynamicTranslations: () => ({ getTranslatedFieldName: (name: string) => name }),
}));
vi.mock('./data-table-settings-menu.js', () => ({ DataTableSettingsMenu: () => null }));
const table = vi.hoisted(() => ({ context: undefined as any }));
vi.mock('./data-table-views-tabs.js', () => ({
    DataTableViewsTabs: () => {
        table.context = useDataTableContext();
        return null;
    },
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const code = { id: 'code', value: { contains: 'A' } };
const columns = [
    { id: 'code', accessorKey: 'code' },
    { id: 'store', header: '', cell: () => null, enableHiding: false, enableColumnFilter: false },
];
const onFilterChange = vi.fn();
const onStoreChange = vi.fn();

function List({ initialStore }: { initialStore?: string[] }) {
    const [store, setStore] = useState(initialStore);
    const [filters, setFilters] = useState<ColumnFiltersState>([code]);
    return (
        <DataTable
            columns={columns}
            data={[]}
            totalItems={0}
            enableViews
            onSearchTermChange={() => undefined}
            columnFilters={filters}
            onFilterChange={(_, next) => {
                onFilterChange(next);
                setFilters(next);
            }}
            facetedFilters={{
                store: {
                    title: 'Store',
                    options: ['1', '2'].map(value => ({ value, label: `Store ${value}` })),
                    control: {
                        value: store,
                        onChange: next => {
                            onStoreChange(next);
                            setStore(next);
                        },
                    },
                },
            }}
        />
    );
}

describe('a faceted filter with a control', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        onFilterChange.mockReset();
        onStoreChange.mockReset();
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    const render = (initialStore?: string[]) =>
        act(async () =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <List initialStore={initialStore} />
                </I18nProvider>,
            ),
        );
    const reported = () => onFilterChange.mock.calls.map(([filters]) => filters);
    const clearFilters = () =>
        Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Clear filters');

    it('shows its value as a filter, which `onFilterChange` does not report', async () => {
        await render(['2']);
        expect(container.textContent).toContain('Store');
        expect(table.context.columnFilters).toEqual([{ id: 'store', value: ['2'] }, code]);
        expect(reported().flat()).not.toContainEqual(expect.objectContaining({ id: 'store' }));
    });

    it('is cleared with the other filters', async () => {
        await render(['2']);
        await act(async () => clearFilters()?.click());
        expect(onStoreChange.mock.calls).toEqual([[undefined]]);
        expect(reported().at(-1)).toEqual([]);
        expect(table.context.columnFilters).toEqual([]);
    });

    it('leaves the other filters alone when only its value changes', async () => {
        await render(['2']);
        onFilterChange.mockReset();
        await act(async () => table.context.setColumnFilters([{ id: 'store', value: ['1'] }, code]));
        expect(onStoreChange.mock.calls).toEqual([[['1']]]);
        expect(onFilterChange).not.toHaveBeenCalled();
    });

    it('is set by a saved view, and cleared by a view without it', async () => {
        await render();
        const other = { id: 'code', value: { contains: 'B' } };
        const noColumns = {} as never;
        await act(async () =>
            table.context.handleApplyView([{ id: 'store', value: ['1'] }, other], noColumns),
        );
        expect(table.context.columnFilters).toEqual([{ id: 'store', value: ['1'] }, other]);
        await act(async () => table.context.handleApplyView([code], noColumns));
        expect(table.context.columnFilters).toEqual([code]);
        expect(onStoreChange.mock.calls).toEqual([[['1']], [undefined]]);
        expect(reported().flat()).not.toContainEqual(expect.objectContaining({ id: 'store' }));
    });
});
