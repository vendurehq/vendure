import { TableHead, TableRow } from '@/vdb/components/ui/table.js';
import type { Row } from '@tanstack/react-table';
import type { ReactNode } from 'react';

/** The groups of a table's rows: see the `rowGroups` prop of the `DataTable`. */
export interface DataTableRowGroups {
    getGroupId: (row: any) => string;
    /** `groupIds` holds the groups of all rows on the page. */
    renderHeading: (heading: { groupId: string; groupIds: string[] }) => ReactNode;
}

/** The heading row of the group which starts with `row`, or nothing above the other rows of a group. */
export function DataTableGroupHeading({
    rowGroups,
    row,
    rows,
    columnCount,
}: Readonly<{ rowGroups: DataTableRowGroups; row: Row<any>; rows: Array<Row<any>>; columnCount: number }>) {
    const groupId = rowGroups.getGroupId(row.original);
    const previous = rows[rows.findIndex(({ id }) => id === row.id) - 1];
    if (previous && rowGroups.getGroupId(previous.original) === groupId) {
        return null;
    }
    const groupIds = Array.from(new Set(rows.map(({ original }) => rowGroups.getGroupId(original))));
    return (
        <TableRow data-slot="data-table-group-heading" className="bg-muted/50">
            <TableHead
                colSpan={columnCount}
                scope="colgroup"
                className="h-9 font-semibold text-foreground-secondary"
            >
                {/* Stays in view when the columns are wider than the table */}
                <span className="sticky start-(--card-ps)">
                    {rowGroups.renderHeading({ groupId, groupIds })}
                </span>
            </TableHead>
        </TableRow>
    );
}
