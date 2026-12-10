import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { ColumnFiltersState, SortingState, Table } from '@tanstack/react-table';
import React, { createContext, ReactNode, useState } from 'react';

export type ColumnConfig = { columnOrder: string[]; columnVisibility: Record<string, boolean> };

export interface DataTableContextValue {
    columnFilters: ColumnFiltersState;
    setColumnFilters: React.Dispatch<React.SetStateAction<ColumnFiltersState>>;
    searchTerm: string;
    setSearchTerm: React.Dispatch<React.SetStateAction<string>>;
    sorting: SortingState;
    setSorting: React.Dispatch<React.SetStateAction<SortingState>>;
    pageId?: string;
    onFilterChange?: (table: Table<any>, filters: ColumnFiltersState) => void;
    onSearchTermChange?: (searchTerm: string) => void;
    onRefresh?: () => void;
    isLoading?: boolean;
    table?: Table<any>;
    handleApplyView: (
        filters: ColumnFiltersState,
        columnConfig: ColumnConfig,
        searchTerm?: string,
        viewId?: string,
    ) => void;
    /**
     * The ID of the saved view that the user applied last. It is kept while the user
     * changes the filters, search term or columns, so that the changes can be saved to that view.
     */
    appliedViewId?: string;
    setAppliedViewId?: (viewId: string | undefined) => void;
}

export const DataTableContext = createContext<DataTableContextValue | undefined>(undefined);

export interface DataTableProviderProps {
    children: ReactNode;
    columnFilters: ColumnFiltersState;
    setColumnFilters: React.Dispatch<React.SetStateAction<ColumnFiltersState>>;
    searchTerm: string;
    setSearchTerm: React.Dispatch<React.SetStateAction<string>>;
    sorting: SortingState;
    setSorting: React.Dispatch<React.SetStateAction<SortingState>>;
    pageId?: string;
    onFilterChange?: (table: Table<any>, filters: ColumnFiltersState) => void;
    /** setColumnFilters already reports edits to onFilterChange in controlled mode. */
    controlledColumnFilters?: boolean;
    onSearchTermChange?: (searchTerm: string) => void;
    onRefresh?: () => void;
    isLoading?: boolean;
    table?: Table<any>;
}

export function DataTableProvider({
    children,
    columnFilters,
    setColumnFilters,
    searchTerm,
    setSearchTerm,
    sorting,
    setSorting,
    pageId,
    onFilterChange,
    controlledColumnFilters,
    onSearchTermChange,
    onRefresh,
    isLoading,
    table,
}: DataTableProviderProps) {
    const { setTableSettings } = useUserSettings();
    const [appliedViewId, setAppliedViewId] = useState<string>();

    const handleApplyView = (
        filters: ColumnFiltersState,
        columnConfig: ColumnConfig,
        viewSearchTerm?: string,
        viewId?: string,
    ) => {
        setAppliedViewId(viewId);
        setColumnFilters(filters);
        if (viewSearchTerm !== undefined && onSearchTermChange) {
            setSearchTerm(viewSearchTerm);
            onSearchTermChange(viewSearchTerm);
        }
        if (!controlledColumnFilters && onFilterChange && table) {
            onFilterChange(table, filters);
        }

        if (pageId && columnConfig.columnOrder) {
            setTableSettings(pageId, 'columnOrder', columnConfig.columnOrder);
        }
        if (pageId && columnConfig.columnVisibility) {
            setTableSettings(pageId, 'columnVisibility', columnConfig.columnVisibility);
        }
    };

    const value: DataTableContextValue = {
        columnFilters,
        setColumnFilters,
        searchTerm,
        setSearchTerm,
        sorting,
        setSorting,
        pageId,
        onFilterChange,
        onSearchTermChange,
        onRefresh,
        isLoading,
        table,
        handleApplyView,
        appliedViewId,
        setAppliedViewId,
    };

    return <DataTableContext.Provider value={value}>{children}</DataTableContext.Provider>;
}
