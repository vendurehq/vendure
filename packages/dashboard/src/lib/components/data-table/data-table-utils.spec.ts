import { getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
    getColumnVisibility,
    getFilterControls,
    SORTING_TABLE_OPTIONS,
    updateFilterControls,
    withControlledFilters,
    withoutControlledFilters,
} from './data-table-utils.js';

const columns = ['id', 'createdAt', 'updatedAt', 'name', 'code'].map(id => ({ id, accessorKey: id }));

describe('getColumnVisibility', () => {
    it('treats an empty defaults map like no defaults', () => {
        const visibility = getColumnVisibility(columns, {});
        expect(visibility).toEqual(getColumnVisibility(columns));
        expect(visibility).toMatchObject({ id: false, createdAt: false, updatedAt: false });
        expect(visibility.name).toBeUndefined();
    });

    it('hides custom fields when the defaults map is empty', () => {
        expect(getColumnVisibility(columns, {}, ['customField'])).toMatchObject({ customField: false });
    });

    it('hides every other column when all defaults are true', () => {
        expect(getColumnVisibility(columns, { name: true })).toMatchObject({
            id: false,
            createdAt: false,
            updatedAt: false,
            name: true,
            code: false,
        });
    });

    it('shows every other column when all defaults are false', () => {
        expect(getColumnVisibility(columns, { name: false })).toMatchObject({
            id: true,
            createdAt: true,
            updatedAt: true,
            name: false,
            code: true,
        });
    });

    it('applies only the given values for a mixed map', () => {
        expect(getColumnVisibility(columns, { name: true, code: false })).toMatchObject({
            id: false,
            createdAt: false,
            updatedAt: false,
            name: true,
            code: false,
        });
    });

    it('gives a column that the saved settings do not name its default', () => {
        expect(getColumnVisibility(columns, { name: true }, undefined, { name: false })).toMatchObject({
            name: false,
            code: false,
        });
        expect(getColumnVisibility(columns, { name: false }, undefined, { name: true })).toMatchObject({
            name: true,
            code: true,
        });
    });

    it('keeps the columns that the saved settings name', () => {
        const saved = { name: false, code: true, customField: true };
        expect(getColumnVisibility(columns, { name: true }, ['customField'], saved)).toMatchObject({
            updatedAt: false,
            name: false,
            code: true,
            customField: true,
        });
    });
});

// A click on a sortable header sorts ascending first, also before any row has loaded
describe('SORTING_TABLE_OPTIONS', () => {
    const columns = [{ id: 'quantity', accessorKey: 'quantity' }];

    function nextSortingOrder(data: Array<{ quantity: number }>, options: object) {
        let order: unknown;
        function Probe() {
            const table = useReactTable({
                data,
                columns,
                getCoreRowModel: getCoreRowModel(),
                state: { sorting: [] },
                onSortingChange: () => undefined,
                ...options,
            });
            order = table.getColumn('quantity')!.getNextSortingOrder();
            return null;
        }
        renderToStaticMarkup(createElement(Probe));
        return order;
    }

    it.each([
        ['before the rows have loaded', []],
        ['for a number column with rows', [{ quantity: 3 }]],
    ])('sorts ascending first %s', (_, data) => {
        expect(nextSortingOrder(data, SORTING_TABLE_OPTIONS)).toBe('asc');
    });
});

describe('the filters which a control holds', () => {
    const name = { id: 'name', value: { contains: 'shoe' } };
    const store = (value: string[] | undefined) => ({ store: { value, onChange: vi.fn() } });

    it('finds the controls of the faceted filters', () => {
        const { store: control } = store(['1']);
        expect(getFilterControls({ store: { control }, state: {}, owner: undefined })).toEqual({
            store: control,
        });
        expect(getFilterControls(undefined)).toEqual({});
    });

    it('shows the held filters before those of the list', () => {
        expect(withControlledFilters([name], store(['1']))).toEqual([{ id: 'store', value: ['1'] }, name]);
    });

    it('takes the value from the control, not from the filters of the list', () => {
        const stale = { id: 'store', value: ['9'] };
        expect(withControlledFilters([stale, name], store(undefined))).toEqual([name]);
        expect(withControlledFilters([stale], store(['1']))).toEqual([{ id: 'store', value: ['1'] }]);
    });

    it('returns the same filters when nothing is held', () => {
        const filters = [name];
        expect(withControlledFilters(filters, {})).toBe(filters);
        expect(withControlledFilters(filters, store(undefined))).toBe(filters);
        expect(withoutControlledFilters(filters, store(['1']))).toBe(filters);
    });

    it('tells a control only a value which changed', () => {
        const controls = store(['1']);
        updateFilterControls([{ id: 'store', value: ['1'] }, name], controls);
        expect(controls.store.onChange).not.toHaveBeenCalled();
        updateFilterControls([{ id: 'store', value: ['2'] }], controls);
        updateFilterControls([name], controls);
        expect(controls.store.onChange.mock.calls).toEqual([[['2']], [undefined]]);
    });
});
