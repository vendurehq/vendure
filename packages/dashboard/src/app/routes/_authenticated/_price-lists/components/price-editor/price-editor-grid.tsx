import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';

import { ENTRIES_PER_VARIANT, type PriceEditorVariant } from '../../hooks/use-price-editor-data.js';
import type { usePriceAudiences, VariantPriceList } from '../../hooks/use-variant-price-lists.js';
import { afterCommit, gridCommand, type GridPosition } from '../../utils/grid-navigation.js';
import type { ColumnReach, PriceCell } from '../../utils/price-editor-cells.js';
import type { Draft, EntryType } from '../../utils/price-editor-drafts.js';

import { DraftCellView, PriceCellInput, type CommitKey } from './price-cell.js';
import { PriceColumnHeader } from './price-column-header.js';

/** A list in the editor with its reach, and the cell of each variant on the page. */
export interface PriceColumn {
    list: VariantPriceList;
    reach: ColumnReach;
    cells: Map<string, PriceCell>;
}

/**
 * The variant's name and SKU. A variant with more entries than the editor reads shows none of
 * them, so a partial row never passes for its prices.
 */
export function VariantName({ variant }: Readonly<{ variant: PriceEditorVariant }>) {
    const max = ENTRIES_PER_VARIANT;
    return (
        <div className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{variant.name}</span>
            <span className="truncate text-xs text-muted-foreground">{variant.sku}</span>
            {variant.overflow && (
                <StatusBadge appearance="icon" tone="warning">
                    <Trans>More than {max} prices. Open the variant to see them.</Trans>
                </StatusBadge>
            )}
        </div>
    );
}

/**
 * How many columns end past the visible edge of the grid, and a way to bring the next one into
 * view. Measured on scroll and resize, so the count follows the scroll.
 */
export function useHiddenColumns(table: RefObject<HTMLTableElement | null>, columnCount: number) {
    const [hidden, setHidden] = useState(0);
    useLayoutEffect(() => {
        const container = table.current?.parentElement;
        if (!container) {
            // The phone layout has no table, so no column is hidden.
            setHidden(0);
            return;
        }
        const measure = () => setHidden(hiddenHeads(container).length);
        measure();
        container.addEventListener('scroll', measure, { passive: true });
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        observer?.observe(container);
        return () => {
            container.removeEventListener('scroll', measure);
            observer?.disconnect();
        };
    }, [table, columnCount]);
    const showNext = useCallback(() => {
        const container = table.current?.parentElement;
        const [next] = container ? hiddenHeads(container) : [];
        next?.scrollIntoView({ block: 'nearest', inline: 'end', behavior: 'smooth' });
    }, [table]);
    return { hidden, showNext };
}

/** The column headers that end past the visible inline end of the container. */
function hiddenHeads(container: HTMLElement) {
    const edge = container.getBoundingClientRect();
    const rtl = getComputedStyle(container).direction === 'rtl';
    return [...container.querySelectorAll<HTMLElement>('thead th:not(:first-child)')].filter(head => {
        const box = head.getBoundingClientRect();
        return rtl ? box.left < edge.left - 1 : box.right > edge.right + 1;
    });
}

/** What the grid and the cards need to edit a cell. The editor builds it from the drafts. */
export interface CellEditing {
    draft: (variant: PriceEditorVariant, column: PriceColumn) => Draft | undefined;
    /** Why the cell can't be saved: the save's failure, or why its value is not a price. */
    problem: (variant: PriceEditorVariant, column: PriceColumn) => string | undefined;
    /** Whether the draft's value is not a price, so the cell shows it as typed. */
    invalid: (variant: PriceEditorVariant, column: PriceColumn) => boolean;
    editable: (variant: PriceEditorVariant, column: PriceColumn) => boolean;
    /** The value an edit starts with, and the type that a value without `%` keeps. */
    value: (variant: PriceEditorVariant, column: PriceColumn) => { text: string; type: EntryType };
    /** Whether the cell has a stored entry that a removal would drop. */
    removable: (variant: PriceEditorVariant, column: PriceColumn) => boolean;
    commit: (variant: PriceEditorVariant, column: PriceColumn, text: string) => void;
    remove: (variant: PriceEditorVariant, column: PriceColumn) => void;
    undo: () => void;
    redo: () => void;
    turnPage: (step: -1 | 1) => void;
}

/**
 * The desktop grid: one row per variant, one column per list. The variant column stays in place
 * while the lists scroll under it. The cells form an ARIA grid with one tab stop: the arrow keys
 * move between them, Enter or a digit edits one, and the status line under the grid describes
 * the focused one.
 */
export function PriceEditorGrid({
    variants,
    columns,
    audiences,
    tableRef,
    editing,
    onFocusCell,
}: Readonly<{
    variants: PriceEditorVariant[];
    columns: PriceColumn[];
    audiences: ReturnType<typeof usePriceAudiences>;
    tableRef: RefObject<HTMLTableElement | null>;
    editing: CellEditing;
    onFocusCell: (focused: { variantId: string; listId: string }) => void;
}>) {
    const { t } = useLingui();
    const [active, setActive] = useState<GridPosition>({ row: 0, column: 0 });
    const [edit, setEdit] = useState<GridPosition & { initial: string }>();
    // A page with fewer rows or columns keeps the tab stop inside the grid.
    const row = Math.min(active.row, Math.max(variants.length - 1, 0));
    const column = Math.min(active.column, Math.max(columns.length - 1, 0));
    const size = { rows: variants.length, columns: columns.length };

    const focus = (next: GridPosition) => {
        setActive(next);
        tableRef.current?.querySelector<HTMLElement>(`[data-cell="${next.row}:${next.column}"]`)?.focus();
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
        if (edit || event.target instanceof HTMLInputElement) {
            return;
        }
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
        const command = gridCommand(event, { row, column }, size, rtl);
        const variant = variants[row];
        const priceColumn = columns[column];
        if (!command || !variant || !priceColumn) {
            return;
        }
        event.preventDefault();
        switch (command.kind) {
            case 'move':
                return focus(command.to);
            case 'undo':
                return editing.undo();
            case 'redo':
                return editing.redo();
            case 'page':
                return editing.turnPage(command.step);
            case 'remove':
                return editing.editable(variant, priceColumn) && editing.remove(variant, priceColumn);
            case 'edit':
            case 'type':
                if (editing.editable(variant, priceColumn)) {
                    const initial =
                        command.kind === 'type' ? command.text : editing.value(variant, priceColumn).text;
                    setEdit({ row, column, initial });
                }
        }
    };

    /**
     * Commits the edit and moves to the next cell. Returns whether it moved: past the end of a row,
     * Tab keeps its default and leaves the grid from the edited cell.
     */
    const commit = (variant: PriceEditorVariant, priceColumn: PriceColumn, text: string, key: CommitKey) => {
        if (!edit) {
            return false;
        }
        editing.commit(variant, priceColumn, text);
        setEdit(undefined);
        if (key === 'blur') {
            return false;
        }
        const next = afterCommit(key === 'Enter' ? 'Enter' : 'Tab', key === 'ShiftTab', edit, size);
        focus(next ?? edit);
        return next !== undefined;
    };

    return (
        <Table
            ref={tableRef}
            pinFirstColumn
            role="grid"
            aria-label={t`Prices`}
            aria-rowcount={variants.length + 1}
            aria-colcount={columns.length + 1}
            className="table-fixed"
        >
            <TableHeader>
                <TableRow className="hover:bg-transparent">
                    <TableHead className="w-56 align-bottom">
                        <Trans>Variant</Trans>
                    </TableHead>
                    {columns.map(({ list, reach }) => (
                        <TableHead
                            key={list.id}
                            className="h-auto w-56 py-2 align-bottom whitespace-normal"
                            data-list-id={list.id}
                        >
                            <PriceColumnHeader list={list} reach={reach} audiences={audiences} />
                        </TableHead>
                    ))}
                </TableRow>
            </TableHeader>
            <TableBody onKeyDown={onKeyDown}>
                {variants.map((variant, rowIndex) => (
                    <TableRow key={variant.id} className="hover:bg-transparent">
                        <TableCell role="rowheader" className="max-w-56">
                            <VariantName variant={variant} />
                        </TableCell>
                        {columns.map((priceColumn, columnIndex) => {
                            const cell = priceColumn.cells.get(variant.id);
                            const current = rowIndex === row && columnIndex === column;
                            const draft = editing.draft(variant, priceColumn);
                            const problem = editing.problem(variant, priceColumn);
                            const editable = editing.editable(variant, priceColumn);
                            const editingThis = edit?.row === rowIndex && edit.column === columnIndex;
                            const variantName = variant.name;
                            const listName = priceColumn.list.name;
                            return (
                                <TableCell
                                    key={priceColumn.list.id}
                                    role="gridcell"
                                    data-cell={`${rowIndex}:${columnIndex}`}
                                    data-cell-kind={cell?.kind}
                                    data-draft={draft?.change.kind}
                                    aria-readonly={!editable}
                                    aria-invalid={!!problem || undefined}
                                    tabIndex={current && !editingThis ? 0 : -1}
                                    // Tailwind's outline width needs an outline style: `outline-none` sets none.
                                    className={cn(
                                        'text-end outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                                        draft && 'border-s-2 border-s-primary',
                                        problem &&
                                            'outline-solid outline-1 -outline-offset-1 outline-destructive',
                                        editingThis && 'py-1',
                                    )}
                                    onFocus={event => {
                                        if (event.target !== event.currentTarget) {
                                            return;
                                        }
                                        setActive({ row: rowIndex, column: columnIndex });
                                        onFocusCell({ variantId: variant.id, listId: priceColumn.list.id });
                                    }}
                                    onDoubleClick={() => {
                                        if (editable && !editingThis) {
                                            const initial = editing.value(variant, priceColumn).text;
                                            setEdit({ row: rowIndex, column: columnIndex, initial });
                                        }
                                    }}
                                >
                                    {editingThis ? (
                                        <PriceCellInput
                                            initial={edit.initial}
                                            type={editing.value(variant, priceColumn).type}
                                            list={priceColumn.list}
                                            label={t`Price of ${variantName} in ${listName}`}
                                            onCommit={(text, key) => commit(variant, priceColumn, text, key)}
                                            onCancel={() => {
                                                setEdit(undefined);
                                                focus(edit);
                                            }}
                                        />
                                    ) : (
                                        cell && (
                                            <DraftCellView
                                                cell={cell}
                                                list={priceColumn.list}
                                                draft={draft}
                                                invalid={editing.invalid(variant, priceColumn)}
                                            />
                                        )
                                    )}
                                </TableCell>
                            );
                        })}
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}
