import { ColumnFiltersState } from '@tanstack/react-table';

import { ColumnConfig } from '../components/data-table/data-table-context.js';
import { TableSettings } from '../providers/user-settings.js';
import { SavedView } from '../types/saved-views.js';

/**
 * Checks if the current filters and search term match any of the provided saved views
 * @param currentFilters - The current column filters
 * @param currentSearchTerm - The current search term
 * @param views - Array of saved views to check against
 * @returns The matching saved view if found, undefined otherwise
 */
export function findMatchingSavedView(
    currentFilters: ColumnFiltersState,
    currentSearchTerm: string,
    views: SavedView[],
): SavedView | undefined {
    return views.find(view => {
        const filtersMatch = JSON.stringify(view.filters) === JSON.stringify(currentFilters);
        const searchMatch = (view.searchTerm || '') === currentSearchTerm;
        return filtersMatch && searchMatch;
    });
}

/**
 * Checks if the current filters match any saved view (user or global)
 * @param currentFilters - The current column filters
 * @param currentSearchTerm - The current search term
 * @param userViews - Array of user saved views
 * @param globalViews - Array of global saved views
 * @returns true if a matching view is found, false otherwise
 */
export function isMatchingSavedView(
    currentFilters: ColumnFiltersState,
    currentSearchTerm: string,
    userViews: SavedView[],
    globalViews: SavedView[],
): boolean {
    const allViews = [...userViews, ...globalViews];
    return findMatchingSavedView(currentFilters, currentSearchTerm, allViews) !== undefined;
}

const DEFAULT_COLUMN_VISIBILITY: Record<string, boolean> = {
    id: false,
    createdAt: false,
    updatedAt: false,
    type: false,
    currencyCode: false,
};

/**
 * Builds the column config that a saved view stores from the table settings of a page.
 * @param tableSettings - The user's table settings for the page, if any
 * @returns The column order and column visibility to store in a saved view
 */
export function getSavedViewColumnConfig(tableSettings: TableSettings | undefined): ColumnConfig {
    return {
        columnVisibility: tableSettings?.columnVisibility ?? DEFAULT_COLUMN_VISIBILITY,
        columnOrder: tableSettings?.columnOrder ?? [],
    };
}

/**
 * Checks if the current filters, search term or columns differ from a saved view.
 * Columns are compared only when the view stores them. For the column visibility, only the
 * columns in the view's map are compared: the table adds its default visibility for the
 * other columns, for example columns that were added after the view was saved.
 * @param view - The saved view to compare with
 * @param currentFilters - The current column filters
 * @param currentSearchTerm - The current search term
 * @param currentColumnConfig - The current column order and column visibility
 * @returns true if the current state differs from the view, false otherwise
 */
export function hasSavedViewChanges(
    view: SavedView,
    currentFilters: ColumnFiltersState,
    currentSearchTerm: string,
    currentColumnConfig: ColumnConfig,
): boolean {
    if (findMatchingSavedView(currentFilters, currentSearchTerm, [view]) === undefined) {
        return true;
    }
    const { columnOrder, columnVisibility } = view.columnConfig ?? {};
    if (columnOrder && JSON.stringify(columnOrder) !== JSON.stringify(currentColumnConfig.columnOrder)) {
        return true;
    }
    if (
        columnVisibility &&
        Object.entries(columnVisibility).some(
            ([columnId, visible]) => (currentColumnConfig.columnVisibility[columnId] ?? true) !== visible,
        )
    ) {
        return true;
    }
    return false;
}
