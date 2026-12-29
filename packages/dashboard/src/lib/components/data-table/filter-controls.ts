import type { ColumnFiltersState } from '@tanstack/react-table';

import type { FacetedFilterControl } from './data-table-utils.js';

type FilterControls = Record<string, FacetedFilterControl>;

/** The controls of the faceted filters whose value is held outside the filters of the list. */
export function getFilterControls(
    facetedFilters: Record<string, { control?: FacetedFilterControl } | undefined> | undefined,
): FilterControls {
    const controls: FilterControls = {};
    for (const [id, filter] of Object.entries(facetedFilters ?? {})) {
        if (filter?.control) {
            controls[id] = filter.control;
        }
    }
    return controls;
}

/** Leaves out the filters which a control holds. */
export function withoutControlledFilters(
    filters: ColumnFiltersState,
    controls: FilterControls,
): ColumnFiltersState {
    return filters.some(filter => controls[filter.id])
        ? filters.filter(filter => !controls[filter.id])
        : filters;
}

/** The filters which the table shows: those the controls hold, then those of the list. */
export function withControlledFilters(
    filters: ColumnFiltersState,
    controls: FilterControls,
): ColumnFiltersState {
    const controlled = Object.entries(controls)
        .filter(([, { value }]) => value !== undefined)
        .map(([id, { value }]) => ({ id, value }));
    const own = withoutControlledFilters(filters, controls);
    return controlled.length ? [...controlled, ...own] : own;
}

/** Tells each control the value which the changed filters of the table have for it. */
export function updateFilterControls(filters: ColumnFiltersState, controls: FilterControls) {
    for (const [id, { value, onChange }] of Object.entries(controls)) {
        const next = filters.find(filter => filter.id === id)?.value as string[] | undefined;
        if (JSON.stringify(next) !== JSON.stringify(value)) {
            onChange(next);
        }
    }
}
