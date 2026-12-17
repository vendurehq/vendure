import { toast } from '@/vdb/components/ui/sonner.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { cn } from '@/vdb/lib/utils.js';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

import { ENTRIES_PER_VARIANT, type PriceEditorVariant } from '../../hooks/use-price-editor-data.js';
import type { usePriceAudiences, VariantPriceList } from '../../hooks/use-variant-price-lists.js';
import {
    afterCommit,
    gridCommand,
    inRange,
    rangeOf,
    type GridPosition,
    type GridSelection,
} from '../../utils/grid-navigation.js';
import type { ColumnReach, PriceCell } from '../../utils/price-editor-cells.js';
import type { Draft, DraftChange, EntryType } from '../../utils/price-editor-drafts.js';
import {
    copyText,
    fillChanges,
    pasteChanges,
    readClipboard,
    removeChanges,
    type RangeCell,
    type RangeChanges,
} from '../../utils/price-editor-paste.js';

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
    /**
     * What the cell holds itself: its draft's change, or its stored entry as a value. Undefined
     * when it shows an inherited price or none.
     */
    content: (variant: PriceEditorVariant, column: PriceColumn) => DraftChange | undefined;
    commit: (variant: PriceEditorVariant, column: PriceColumn, text: string) => void;
    remove: (variant: PriceEditorVariant, column: PriceColumn) => void;
    /** Changes many cells as one undo step. */
    apply: (
        changes: Array<{ variant: PriceEditorVariant; column: PriceColumn; change: DraftChange }>,
    ) => void;
    /** A save is running, so no cell takes a change. */
    busy: boolean;
    precision: number;
    undo: () => void;
    redo: () => void;
    turnPage: (step: -1 | 1) => void;
}

/**
 * The desktop grid: one row per variant, one column per list. The variant column stays in place
 * while the lists scroll under it. The cells form an ARIA grid with one tab stop: the arrow keys
 * move between them, Enter or a digit edits one, and the status line under the grid describes
 * the focused one. Shift with an arrow or a click spans a range, which Delete, copy, paste and
 * fill act on.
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
    const [selection, setSelection] = useState<GridSelection>({
        active: { row: 0, column: 0 },
        extent: { row: 0, column: 0 },
    });
    const [edit, setEdit] = useState<GridPosition & { initial: string }>();
    // The clipboard goes through a hidden text field: every browser copies from and pastes into
    // a text field, and no clipboard permission is needed.
    const bridge = useRef<HTMLTextAreaElement>(null);
    const size = { rows: variants.length, columns: columns.length };
    // A page with fewer rows or columns keeps the tab stop and the range inside the grid.
    const clamp = (at: GridPosition) => ({
        row: Math.min(at.row, Math.max(size.rows - 1, 0)),
        column: Math.min(at.column, Math.max(size.columns - 1, 0)),
    });
    const active = clamp(selection.active);
    const extent = clamp(selection.extent);
    const range = rangeOf({ active, extent });
    const spans = range.top !== range.bottom || range.left !== range.right;

    const cellElement = (at: GridPosition) =>
        tableRef.current?.querySelector<HTMLElement>(`[data-cell="${at.row}:${at.column}"]`);
    const focus = (next: GridPosition) => {
        setSelection({ active: next, extent: next });
        cellElement(next)?.focus();
    };
    const extendTo = (to: GridPosition) => {
        setSelection({ active, extent: to });
        cellElement(to)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    const backToGrid = () => {
        if (document.activeElement === bridge.current) {
            cellElement(active)?.focus({ preventScroll: true });
        }
    };

    const rangeCell = ({ row, column }: GridPosition): RangeCell => ({
        editable: editing.editable(variants[row], columns[column]),
        type: editing.value(variants[row], columns[column]).type,
        list: columns[column].list,
    });
    const contentAt = ({ row, column }: GridPosition) => editing.content(variants[row], columns[column]);
    /** Applies the changes as one undo step, and says what was left out. */
    const applyRange = (result: RangeChanges, action: 'paste' | 'fill' | 'remove') => {
        editing.apply(
            result.changes.map(({ row, column, change }) => ({
                variant: variants[row],
                column: columns[column],
                change,
            })),
        );
        reportRange(result, action);
    };
    const paste = (text: string) => {
        if (editing.busy) {
            return;
        }
        const result = pasteChanges(readClipboard(text), range, size, rangeCell, editing.precision);
        // Blank values change nothing, so a blank paste says nothing either.
        if (result.changes.length || result.readOnly || result.dropped) {
            applyRange(result, 'paste');
        }
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
        if (edit || event.target instanceof HTMLInputElement) {
            return;
        }
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
        const command = gridCommand(event, { active, extent }, size, rtl);
        const variant = variants[active.row];
        const priceColumn = columns[active.column];
        if (!command || !variant || !priceColumn) {
            return;
        }
        // Copy and paste keep the key's default, so the browser copies from or pastes into the
        // hidden text field that the key moved focus to.
        if (command.kind === 'copy') {
            const target = bridge.current;
            if (target) {
                target.value = copyText(range, contentAt);
                target.focus({ preventScroll: true });
                target.select();
            }
            return;
        }
        if (command.kind === 'paste') {
            if (bridge.current) {
                bridge.current.value = '';
                bridge.current.focus({ preventScroll: true });
            }
            return;
        }
        event.preventDefault();
        switch (command.kind) {
            case 'move':
                return focus(command.to);
            case 'extend':
                return extendTo(command.to);
            case 'undo':
                return editing.undo();
            case 'redo':
                return editing.redo();
            case 'page':
                return editing.turnPage(command.step);
            case 'remove':
                return editing.busy || applyRange(removeChanges(range, rangeCell), 'remove');
            case 'fill':
                return (
                    editing.busy ||
                    applyRange(
                        fillChanges(range, command.direction, contentAt, rangeCell, editing.precision),
                        'fill',
                    )
                );
            case 'edit':
            case 'type':
                if (editing.editable(variant, priceColumn)) {
                    const initial =
                        command.kind === 'type' ? command.text : editing.value(variant, priceColumn).text;
                    setEdit({ ...active, initial });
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
        <>
            <Table
                ref={tableRef}
                pinFirstColumn
                role="grid"
                aria-label={t`Prices`}
                aria-rowcount={variants.length + 1}
                aria-colcount={columns.length + 1}
                aria-multiselectable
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
                                const position = { row: rowIndex, column: columnIndex };
                                const current = rowIndex === active.row && columnIndex === active.column;
                                const selected = spans && inRange(range, rowIndex, columnIndex);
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
                                        aria-selected={selected}
                                        tabIndex={current && !editingThis ? 0 : -1}
                                        // Tailwind's outline width needs an outline style: `outline-none` sets none.
                                        className={cn(
                                            'text-end outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                                            selected && 'bg-muted',
                                            draft && 'border-s-2 border-s-primary',
                                            problem &&
                                                'outline-solid outline-1 -outline-offset-1 outline-destructive',
                                            editingThis && 'py-1',
                                        )}
                                        onMouseDown={event => {
                                            if (edit || editingThis) {
                                                return;
                                            }
                                            if (event.shiftKey) {
                                                // Focus stays on the focused cell, and no text gets selected.
                                                event.preventDefault();
                                                setSelection({ active, extent: position });
                                                cellElement(active)?.focus({ preventScroll: true });
                                            } else {
                                                setSelection({ active: position, extent: position });
                                            }
                                        }}
                                        onFocus={event => {
                                            if (event.target !== event.currentTarget) {
                                                return;
                                            }
                                            // Focus that comes back to the focused cell keeps its range.
                                            if (!current) {
                                                setSelection({ active: position, extent: position });
                                            }
                                            onFocusCell({
                                                variantId: variant.id,
                                                listId: priceColumn.list.id,
                                            });
                                        }}
                                        onDoubleClick={() => {
                                            if (editable && !editingThis) {
                                                const initial = editing.value(variant, priceColumn).text;
                                                setEdit({ ...position, initial });
                                            }
                                        }}
                                    >
                                        {editingThis ? (
                                            <PriceCellInput
                                                initial={edit.initial}
                                                type={editing.value(variant, priceColumn).type}
                                                list={priceColumn.list}
                                                label={t`Price of ${variantName} in ${listName}`}
                                                onCommit={(text, key) =>
                                                    commit(variant, priceColumn, text, key)
                                                }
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
            <textarea
                ref={bridge}
                aria-hidden
                tabIndex={-1}
                className="pointer-events-none fixed start-0 top-0 size-px resize-none opacity-0"
                onCopy={event => {
                    // The whole range goes on the clipboard, whatever part of it the browser selected.
                    event.clipboardData.setData('text/plain', event.currentTarget.value);
                    event.preventDefault();
                    backToGrid();
                }}
                onPaste={event => {
                    event.preventDefault();
                    backToGrid();
                    paste(event.clipboardData.getData('text/plain'));
                }}
                // When the browser copied or pasted nothing, focus still returns to the grid.
                onKeyUp={backToGrid}
            />
        </>
    );
}

/**
 * Says what a paste, a fill or a removal left out. A paste always says how many prices it pasted;
 * a fill or a removal speaks only when it met read-only cells.
 */
function reportRange(result: RangeChanges, action: 'paste' | 'fill' | 'remove') {
    const { prices, readOnly, dropped } = result;
    const notes = [
        readOnly > 0 && plural(readOnly, { one: '# cell was read-only', other: '# cells were read-only' }),
        dropped > 0 &&
            plural(dropped, {
                one: '# value did not fit and was dropped',
                other: '# values did not fit and were dropped',
            }),
        // The same words as the count above the grid.
        result.invalid > 0 &&
            plural(result.invalid, { one: '# value is not a price', other: '# values are not prices' }),
    ].filter(note => note !== false);
    if (action !== 'paste') {
        if (readOnly > 0) {
            toast.warning(notes[0]);
        }
        return;
    }
    const title = plural(prices, { one: 'Pasted # price', other: 'Pasted # prices' });
    if (!notes.length) {
        toast.success(title);
        return;
    }
    toast.warning(title, {
        description: (
            <>
                {notes.map(note => (
                    <p key={note}>{note}</p>
                ))}
            </>
        ),
    });
}
