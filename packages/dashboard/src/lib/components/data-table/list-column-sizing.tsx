import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { CellContext, ColumnDef, flexRender, VisibilityState } from '@tanstack/react-table';
import type { DataTableColumnMeta } from '@vendure-io/ui/components/molecules/data-table/data-table';
import React from 'react';

import { FieldInfo } from '@/vdb/framework/document-introspection/get-document-structure.js';
import { IDENTIFIER_FIELD_NAMES } from './use-generated-columns.js';

/** The columns whose cells keep their own size: the checkbox, the row menu and the drag handle. */
const OWN_SIZE_COLUMNS = new Set(['selection', 'actions', '__drag_handle__']);

/** A code, a slug, a SKU or a token. */
const IDENTIFIER_WIDTH = '12rem';
/**
 * The narrowest the main column gets. It also gives the main column the larger
 * share of the spare width: the table shares it out by the columns' widths
 * without content, which are their headers' and this.
 */
const MAIN_MIN_WIDTH = '9rem';

/** The width of a column whose content has a known width, by its field type. */
function widthForField(fieldInfo: FieldInfo | undefined): string | undefined {
    if (!fieldInfo || fieldInfo.list) return undefined;
    switch (fieldInfo.type) {
        case 'Asset':
            return '5.5rem';
        case 'ID':
            return '6rem';
        case 'Boolean':
            return '7rem';
        case 'Int':
        case 'Float':
        case 'Money':
            return '7rem';
        case 'DateTime':
            return '11rem';
    }
    if (fieldInfo.type === 'String' && IDENTIFIER_FIELD_NAMES.has(fieldInfo.name)) return IDENTIFIER_WIDTH;
    return undefined;
}

type ColumnMeta = DataTableColumnMeta & { fieldInfo?: FieldInfo };

const renderValue = (context: CellContext<any, any>) => context.renderValue()?.toString?.() ?? null;

/**
 * The cell content box. It adds nothing to the column's width, so text wider
 * than the column ends in an ellipsis instead of widening it. It reaches into
 * the cell's start padding, so a badge or a button that pulls back to line up
 * with the header (`--content-inset`) is not cut off. A row of chips stays on
 * one line, like the text of a cell.
 */
const FIT_TO_COLUMN_CLASS =
    '[--fit-gutter:calc(var(--spacing)*2+var(--column-indent,0px))] -ms-(--fit-gutter) ps-(--fit-gutter) ' +
    'min-w-[calc(100%+var(--fit-gutter))] max-w-0 truncate *:flex-nowrap';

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
 * - a column with a known content width (an image, an id, a status, a
 *   number, a date, a code) gets that width, unless it sets its own;
 * - the first visible column without a width is the main column: it gets a
 *   minimum width, and with it the larger share of the rest of the row;
 * - every cell's content fits its column (see `FIT_TO_COLUMN_CLASS`), so the
 *   columns without a width share the row by their headers alone.
 *
 * A column that sets `meta.width` or `meta.minWidth` keeps it.
 */
export function sizeListColumns<TData>(
    columns: Array<ColumnDef<TData, any>>,
    visibility: VisibilityState,
): Array<ColumnDef<TData, any>> {
    const sized = columns.map(column => {
        if (column.id && OWN_SIZE_COLUMNS.has(column.id)) return column;
        const meta = (column.meta ?? {}) as ColumnMeta;
        const width = meta.width ?? (meta.minWidth == null ? widthForField(meta.fieldInfo) : undefined);
        return {
            ...column,
            meta: width == null ? column.meta : { ...meta, width },
            cell: fitToColumn(column.cell ?? renderValue),
        };
    });
    const flexible = (column: ColumnDef<TData, any>) => {
        const meta = (column.meta ?? {}) as ColumnMeta;
        return !OWN_SIZE_COLUMNS.has(column.id ?? '') && meta.width == null;
    };
    const visible = (column: ColumnDef<TData, any>) => visibility[column.id ?? ''] !== false;
    const main =
        sized.find(
            column => flexible(column) && visible(column) && (column.meta as ColumnMeta)?.minWidth != null,
        ) ?? sized.find(column => flexible(column) && visible(column));
    return sized.map(column => {
        if (column !== main) return column;
        const meta = (column.meta ?? {}) as ColumnMeta;
        return { ...column, meta: { ...meta, minWidth: meta.minWidth ?? MAIN_MIN_WIDTH } };
    });
}

/** The loading cell of an image column: the thumbnail's size, so a loading row is as tall as a loaded one. */
const THUMBNAIL_SKELETON = <Skeleton className="size-[50px] rounded-sm" />;

/** Loading cells for the columns whose cells are taller than a text line: the image columns. */
export function listSkeletonCells(columns: Array<ColumnDef<any, any>>): Record<string, React.ReactNode> {
    return Object.fromEntries(
        columns
            .filter(column => ((column.meta ?? {}) as ColumnMeta).fieldInfo?.type === 'Asset' && column.id)
            .map(column => [column.id as string, THUMBNAIL_SKELETON]),
    );
}
