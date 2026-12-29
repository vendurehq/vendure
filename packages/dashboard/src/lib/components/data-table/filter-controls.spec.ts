import { describe, expect, it, vi } from 'vitest';

import {
    getFilterControls,
    updateFilterControls,
    withControlledFilters,
    withoutControlledFilters,
} from './filter-controls.js';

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
