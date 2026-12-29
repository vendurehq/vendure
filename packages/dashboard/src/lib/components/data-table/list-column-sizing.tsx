import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { FieldInfo } from '@/vdb/framework/document-introspection/get-document-structure.js';
import { getDisplayComponent } from '@/vdb/framework/extension-api/display-component-extensions.js';
import { CellContext, ColumnDef, flexRender, VisibilityState } from '@tanstack/react-table';
import {
    DataTableSkeletonLine,
    type DataTableColumnMeta,
} from '@vendure-io/ui/components/molecules/data-table/data-table';
import React from 'react';

import { isDateField } from './date-field.js';
import { IDENTIFIER_FIELD_NAMES } from './use-generated-columns.js';

/** The columns whose cells keep their own size: the checkbox, the row menu and the drag handle. */
const OWN_SIZE_COLUMNS = new Set(['selection', 'actions', '__drag_handle__']);

/** A code or a slug. */
const IDENTIFIER_WIDTH = '12rem';
/** A SKU or a token: shows its start, which tells one from another. */
const SHORT_IDENTIFIER_WIDTH = '9rem';
const SHORT_IDENTIFIER_FIELD_NAMES = new Set(['sku', 'token']);
/** A state, shown as a badge: "Payment authorized", "Partially delivered". */
const STATE_WIDTH = '10rem';
/** A text column next to the main column: a name part, a phone number, a list of chips. */
const TEXT_WIDTH = '7rem';
/** The narrowest the main column gets. */
const MAIN_MIN_WIDTH = '9.25rem';
/**
 * The main column's width. In a table with automatic layout a column at 100%
 * takes all the width the other columns leave, and the other columns keep
 * their own widths.
 */
const MAIN_WIDTH = '100%';

/**
 * The width of a column whose content has a known width, by its field type.
 * A header wider than this widens the column: a header cell does not shrink
 * below its text.
 */
function widthForField(fieldInfo: FieldInfo | undefined): string | undefined {
    if (!fieldInfo || fieldInfo.list) return undefined;
    switch (fieldInfo.type) {
        case 'Asset':
            return '5.5rem';
        case 'ID':
            return '6rem';
        case 'Boolean':
            return '6rem';
        case 'Int':
        case 'Float':
        case 'Money':
            return '6.5rem';
        case 'DateTime':
            return '11rem';
    }
    if (fieldInfo.type === 'String' && fieldInfo.name === 'state') return STATE_WIDTH;
    if (fieldInfo.type === 'String' && SHORT_IDENTIFIER_FIELD_NAMES.has(fieldInfo.name)) {
        return SHORT_IDENTIFIER_WIDTH;
    }
    if (fieldInfo.type === 'String' && IDENTIFIER_FIELD_NAMES.has(fieldInfo.name)) return IDENTIFIER_WIDTH;
    return undefined;
}

/** A column that can be the main column: a text column, which includes a code, but not a state. */
function isTextField(fieldInfo: FieldInfo | undefined): boolean {
    if (!fieldInfo) return true;
    if (fieldInfo.type !== 'String' || fieldInfo.list) return false;
    return widthForField(fieldInfo) == null || IDENTIFIER_FIELD_NAMES.has(fieldInfo.name);
}

type ColumnMeta = DataTableColumnMeta & {
    fieldInfo?: FieldInfo;
    hasCustomCell?: boolean;
    displayComponentId?: string;
};

const renderValue = (context: CellContext<any, any>) => context.renderValue()?.toString?.() ?? null;

/**
 * The cell content box. It adds nothing to the column's width, so text wider
 * than the column ends in an ellipsis instead of widening it. It reaches into
 * the cell's start padding, so a badge or a button that pulls back to line up
 * with the header (`--content-inset`) is not cut off. A row of chips stays on
 * one line, like the text of a cell. A chip, such as a code's copy chip, is
 * no wider than the column (with the start padding it pulls back into), so
 * its own text ends in an ellipsis.
 * `CutCellTooltip` shows the full text of a cut cell.
 *
 * A box with a cut name can't scroll (`overflow-clip`). The browser would scroll it when the link gets
 * the focus. The router saves the position of one element in 100 ms, so the list would then open at
 * an older position on Back. A box with a button still scrolls, because a button past the edge has to
 * come into view when it gets the focus.
 *
 * While rows are selected, a click on a row selects it and only the name is
 * the row link. Its focus ring then goes around the name, outside the name's
 * box: 2px wide at a 2px offset. The box clips at its padding edge, so a box
 * that holds a named row link takes those 4px of room on the top, bottom and
 * end (`--fit-ring`), and pulls back by the same amount: the text, the
 * ellipsis and the row height do not move. A link without a visible name
 * draws its ring around the row-end chevron slot, outside this box.
 * `DetailPageButton` puts a plain text name in its own ellipsis box, no wider
 * than this one, so a cut name's ring stays inside that room too.
 */
const FIT_TO_COLUMN_CLASS =
    '[--fit-gutter:calc(var(--spacing)*2+var(--column-indent,0px))] -ms-(--fit-gutter) ps-(--fit-gutter) ' +
    '[--fit-ring:0px] in-data-click-selects:has-[[data-slot=data-table-row-link]:not([data-nameless])]:[--fit-ring:4px] ' +
    '-my-(--fit-ring) py-(--fit-ring) -me-(--fit-ring) pe-(--fit-ring) ' +
    'min-w-[calc(100%+var(--fit-gutter)+var(--fit-ring))] max-w-0 truncate *:max-w-[calc(100%+var(--content-inset,0px))] *:flex-nowrap ' +
    'has-[[data-slot=data-table-row-link]]:not-has-[button]:overflow-clip';

type CellRenderer = NonNullable<ColumnDef<any, any>['cell']>;

// One wrapper per inner cell. flexRender() makes the cell function the cell's component
// type, so a new wrapper on every render would remount every cell.
const fittedCells = new WeakMap<object, CellRenderer>();
const fittedStringCells = new Map<string, CellRenderer>();

function fitToColumn(cell: CellRenderer): CellRenderer {
    const cached = typeof cell === 'string' ? fittedStringCells.get(cell) : fittedCells.get(cell);
    if (cached) return cached;
    const fitted: CellRenderer = (context: CellContext<any, any>) => (
        <div data-slot="fit-to-column" className={FIT_TO_COLUMN_CLASS}>
            {flexRender(cell, context)}
        </div>
    );
    if (typeof cell === 'string') fittedStringCells.set(cell, fitted);
    else fittedCells.set(cell, fitted);
    return fitted;
}

/**
 * Sizes the columns of a list from their definitions alone, never from the
 * rows, so the columns are in the same place while the skeleton rows show,
 * once the rows arrive and on every page:
 *
 * - the main column is the first visible text column without a set width,
 *   or the first such column that sets a minimum width. It is the column that
 *   names the row (a name or a code) and takes the width the others leave;
 * - a column with a known content width (an image, an id, a status, a
 *   number, a date, a code) gets that width, unless it sets its own;
 * - every other column gets a text column's width;
 * - every cell's content fits its column (see `FIT_TO_COLUMN_CLASS`).
 *
 * A column that sets `meta.width` keeps it. One that sets only `meta.minWidth`
 * keeps that and no width.
 */
export function sizeListColumns<TData>(
    columns: Array<ColumnDef<TData, any>>,
    visibility: VisibilityState,
): Array<ColumnDef<TData, any>> {
    const metaOf = (column: ColumnDef<TData, any>) => (column.meta ?? {}) as ColumnMeta;
    const candidate = (column: ColumnDef<TData, any>) =>
        !OWN_SIZE_COLUMNS.has(column.id ?? '') &&
        visibility[column.id ?? ''] !== false &&
        metaOf(column).width == null &&
        isTextField(metaOf(column).fieldInfo);
    const main =
        columns.find(column => candidate(column) && metaOf(column).minWidth != null) ??
        columns.find(candidate);
    return columns.map(column => {
        if (column.id && OWN_SIZE_COLUMNS.has(column.id)) return column;
        const meta = metaOf(column);
        const cell = fitToColumn(column.cell ?? renderValue);
        if (column === main) {
            return {
                ...column,
                cell,
                meta: { ...meta, width: MAIN_WIDTH, minWidth: meta.minWidth ?? MAIN_MIN_WIDTH },
            };
        }
        const width =
            meta.width ?? (meta.minWidth == null ? (widthForField(meta.fieldInfo) ?? TEXT_WIDTH) : undefined);
        return { ...column, cell, meta: width === meta.width ? column.meta : { ...meta, width } };
    });
}

/** The loading cell of an image column: the thumbnail's size, so a loading row is as tall as a loaded one. */
const THUMBNAIL_SKELETON = <Skeleton className="size-[50px] rounded-sm" />;

/**
 * The loading cell of a date column: the date, and its time on a second line. An extension's display
 * component can draw a date on one line. It can be registered after the columns are made, so it is
 * looked up when the cell is drawn.
 */
function DateSkeleton({ displayComponentId }: Readonly<{ displayComponentId?: string }>) {
    if (displayComponentId && getDisplayComponent(displayComponentId)) return <DataTableSkeletonLine />;
    return (
        <div className="flex flex-col">
            <DataTableSkeletonLine className="text-sm" />
            <DataTableSkeletonLine className="text-xs" />
        </div>
    );
}

function skeletonCell({ fieldInfo, hasCustomCell, displayComponentId }: ColumnMeta): React.ReactNode {
    if (fieldInfo?.type === 'Asset') return THUMBNAIL_SKELETON;
    // A custom cell can draw a date on one line, such as "2 hours ago"
    if (fieldInfo && isDateField(fieldInfo) && !hasCustomCell) {
        return <DateSkeleton displayComponentId={displayComponentId} />;
    }
    return undefined;
}

/** Loading cells for the columns whose cells are taller than a text line: images and dates. */
export function listSkeletonCells(columns: Array<ColumnDef<any, any>>): Record<string, React.ReactNode> {
    return Object.fromEntries(
        columns.flatMap(column => {
            const cell = skeletonCell((column.meta ?? {}) as ColumnMeta);
            return column.id && cell ? [[column.id, cell]] : [];
        }),
    );
}
