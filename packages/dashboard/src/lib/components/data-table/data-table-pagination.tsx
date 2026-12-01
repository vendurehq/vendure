import { useLingui } from '@lingui/react/macro';
import { Table } from '@tanstack/react-table';

import { TablePagination } from '@/vdb/components/ui/data-table-components.js';

interface DataTablePaginationProps<TData> {
    table: Table<TData>;
}

/**
 * @description
 * The design-system `TablePagination` driven by a TanStack table instance.
 *
 * A table with manual pagination that sets `pageCount` but not `rowCount` has no
 * total: `getRowCount()` would count the loaded rows only. The footer then shows
 * "Page 1 of 6" in place of the item range.
 */
export function DataTablePagination<TData>({ table }: DataTablePaginationProps<TData>) {
    const { t } = useLingui();
    const { pageIndex, pageSize } = table.getState().pagination;
    const totalKnown = table.options.rowCount != null || !table.options.manualPagination;
    const pageCount = table.getPageCount();
    // A page count of -1 means unknown: allow one more page, as TanStack's `getCanNextPage()` does.
    const totalItems = totalKnown
        ? table.getRowCount()
        : (pageCount < 0 ? pageIndex + 2 : Math.max(pageCount, 1)) * pageSize;

    return (
        <TablePagination
            page={pageIndex + 1}
            pageSize={pageSize}
            totalItems={totalItems}
            onPageChange={page => table.setPageIndex(page - 1)}
            onPageSizeChange={size => table.setPageSize(size)}
            pageSizeOptions={[10, 20, 30, 40, 50]}
            pageSizeLabel={t`Rows per page`}
            formatRange={
                totalKnown
                    ? undefined
                    : () =>
                          t`Page ${table.getState().pagination.pageIndex + 1} of ${table.getPageCount() || 1}`
            }
        />
    );
}
