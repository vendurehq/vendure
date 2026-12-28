import { Button } from '@/vdb/components/ui/button.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { cn } from '@/vdb/lib/utils.js';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';

import type {
    usePriceAudiences,
    VariantPriceList,
} from '../../../../../common/prices/use-variant-price-lists.js';
import { ENTRIES_PER_VARIANT, type PriceEditorVariant } from '../../hooks/use-price-editor-data.js';
import {
    afterCommit,
    clampSelection,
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
    pastedCounts,
    pasteChanges,
    readClipboard,
    removeChanges,
    type RangeCell,
    type RangeChanges,
} from '../../utils/price-editor-paste.js';
import type { EditorRow } from '../../utils/price-editor-tiers.js';

import { DraftCellView, PriceCellInput, type CommitKey } from './price-cell.js';
import { PriceColumnHeader } from './price-column-header.js';

/** A list in the editor with its reach, and the cell of each row on the page, by row key. */
export interface PriceColumn {
    list: VariantPriceList;
    reach: ColumnReach;
    cells: Map<string, PriceCell>;
}

/** A row of the editor: a variant at quantity 1, or one of its quantity tiers. */
export type PriceEditorRow = EditorRow<PriceEditorVariant>;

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
 * Shows or hides the quantity tiers of a variant under its row. It names how many tiers the
 * variant has, shown or not.
 */
export function TierToggle({
    row,
    shown,
    onToggle,
}: Readonly<{ row: PriceEditorRow; shown: boolean; onToggle: () => void }>) {
    const count = row.tiers.length;
    const variantName = row.variant.name;
    return (
        <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 tabular-nums"
            aria-expanded={shown}
            aria-label={
                shown
                    ? plural(count, {
                          one: `Hide # quantity tier of ${variantName}`,
                          other: `Hide # quantity tiers of ${variantName}`,
                      })
                    : plural(count, {
                          one: `Show # quantity tier of ${variantName}`,
                          other: `Show # quantity tiers of ${variantName}`,
                      })
            }
            onClick={onToggle}
        >
            +{count}
        </Button>
    );
}

/**
 * The name of a tier row: the quantity it starts at. In the grid, screen readers hear the variant
 * first. `plain` is the name alone, for a line that names the variant already.
 */
export function TierName({ row, plain = false }: Readonly<{ row: PriceEditorRow; plain?: boolean }>) {
    const minQuantity = row.minQuantity;
    if (plain) {
        return <Trans>{minQuantity} or more</Trans>;
    }
    return (
        <span className="block ps-4 text-sm text-muted-foreground tabular-nums">
            <span className="sr-only">{row.variant.name} · </span>
            <Trans>{minQuantity} or more</Trans>
        </span>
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
    draft: (row: PriceEditorRow, column: PriceColumn) => Draft | undefined;
    /** Why the cell can't be saved: the save's failure, or why its value is not a price. */
    problem: (row: PriceEditorRow, column: PriceColumn) => string | undefined;
    /** Whether the draft's value is not a price, so the cell shows it as typed. */
    invalid: (row: PriceEditorRow, column: PriceColumn) => boolean;
    editable: (row: PriceEditorRow, column: PriceColumn) => boolean;
    /** The value an edit starts with, and the type that a value without `%` keeps. */
    value: (row: PriceEditorRow, column: PriceColumn) => { text: string; type: EntryType };
    /** Whether the cell has a stored entry that a removal would drop. */
    removable: (row: PriceEditorRow, column: PriceColumn) => boolean;
    /**
     * What the cell holds itself: its draft's change, or its stored entry as a value. Undefined
     * when it shows an inherited price or none.
     */
    content: (row: PriceEditorRow, column: PriceColumn) => DraftChange | undefined;
    commit: (row: PriceEditorRow, column: PriceColumn, text: string) => void;
    remove: (row: PriceEditorRow, column: PriceColumn) => void;
    /**
     * Changes many cells as one undo step. Returns the new draft of each cell that changed:
     * undefined for a cell that is back at its stored price.
     */
    apply: (
        changes: Array<{ row: PriceEditorRow; column: PriceColumn; change: DraftChange }>,
    ) => Array<Draft | undefined>;
    /** A save is running, so no cell takes a change. */
    busy: boolean;
    precision: number;
    undo: () => void;
    redo: () => void;
    turnPage: (step: -1 | 1) => void;
}

/**
 * The desktop grid: one row per variant, and under it a row per quantity tier when its tiers
 * show; one column per list. The variant column stays in place while the lists scroll under it.
 * The cells form an ARIA grid with one tab stop: the arrow keys move between them, Enter or a
 * digit edits one, and the status line under the grid describes the focused one. Shift with an
 * arrow or a click spans a range, which Delete, copy, paste and fill act on.
 */
export function PriceEditorGrid({
    rows,
    columns,
    audiences,
    tableRef,
    editing,
    selection,
    onSelectionChange,
    onFocusCell,
    tiersShown,
    onToggleTiers,
}: Readonly<{
    rows: PriceEditorRow[];
    columns: PriceColumn[];
    audiences: ReturnType<typeof usePriceAudiences>;
    tableRef: RefObject<HTMLTableElement | null>;
    editing: CellEditing;
    /** The focused cell and the range it spans. The editor keeps it, so Adjust prices can read it. */
    selection: GridSelection;
    onSelectionChange: (selection: GridSelection) => void;
    onFocusCell: (focused: { rowKey: string; listId: string }) => void;
    /** Whether the tier rows of a variant show. */
    tiersShown: (variantId: string) => boolean;
    onToggleTiers: (variantId: string) => void;
}>) {
    const { t } = useLingui();
    const [edit, setEdit] = useState<GridPosition & { initial: string }>();
    const size = { rows: rows.length, columns: columns.length };
    const { active, extent } = clampSelection(selection, size);
    const range = rangeOf({ active, extent });
    const spans = range.top !== range.bottom || range.left !== range.right;

    const cellElement = (at: GridPosition) =>
        tableRef.current?.querySelector<HTMLElement>(`[data-cell="${at.row}:${at.column}"]`);
    const focus = (next: GridPosition) => {
        onSelectionChange({ active: next, extent: next });
        cellElement(next)?.focus();
    };
    const extendTo = (to: GridPosition) => {
        onSelectionChange({ active, extent: to });
        cellElement(to)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    const throughTextField = (copied?: string) => {
        const host = tableRef.current?.parentElement;
        if (host) {
            clipboardField(
                host,
                t`Prices`,
                copied,
                () => cellElement(active)?.focus({ preventScroll: true }),
                paste,
            );
        }
    };

    const rangeCell = ({ row, column }: GridPosition): RangeCell => ({
        editable: editing.editable(rows[row], columns[column]),
        type: editing.value(rows[row], columns[column]).type,
    });
    const contentAt = ({ row, column }: GridPosition) => editing.content(rows[row], columns[column]);
    /**
     * Says what a paste, a fill or a removal did. A paste says how many prices it changed and what
     * it left out. A fill or a removal of a range speaks only when it changed nothing because the
     * cells are read-only; on one read-only cell it stays silent. A new message replaces the last,
     * and sonner keeps the fields of the last one that a new one leaves out, so each one sets its
     * `description`.
     */
    const report = (result: RangeChanges, applied: Array<Draft | undefined>, action: RangeAction) => {
        const { readOnly, dropped } = result;
        if (action !== 'paste') {
            if (spans && !applied.length && readOnly > 0) {
                toast.warning(readOnlyNote(readOnly), { id: RANGE_TOAST, description: undefined });
            }
            return;
        }
        const counts = pastedCounts(applied, editing.precision);
        const { prices } = counts;
        const notes = [
            readOnly > 0 && readOnlyNote(readOnly),
            dropped > 0 &&
                plural(dropped, {
                    one: '# value did not fit and was dropped',
                    other: '# values did not fit and were dropped',
                }),
            // The same words as the count above the grid.
            counts.invalid > 0 &&
                plural(counts.invalid, { one: '# value is not a price', other: '# values are not prices' }),
        ].filter(note => note !== false);
        // Values that are not prices change their cells too, so they count as a change.
        const changed = applied.length > 0;
        const title = changed
            ? plural(prices, { one: 'Pasted # price', other: 'Pasted # prices' })
            : t`No prices changed`;
        if (!notes.length) {
            (changed ? toast.success : toast.info)(title, { id: RANGE_TOAST, description: undefined });
            return;
        }
        toast.warning(title, {
            id: RANGE_TOAST,
            description: (
                <>
                    {notes.map(note => (
                        <p key={note}>{note}</p>
                    ))}
                </>
            ),
        });
    };
    /** Applies the changes as one undo step, and says what it did. */
    const applyRange = (result: RangeChanges, action: RangeAction) => {
        const applied = editing.apply(
            result.changes.map(({ row, column, change }) => ({
                row: rows[row],
                column: columns[column],
                change,
            })),
        );
        report(result, applied, action);
    };
    const paste = (text: string) => {
        if (editing.busy) {
            return;
        }
        const result = pasteChanges(readClipboard(text), range, size, rangeCell);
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
        const row = rows[active.row];
        const priceColumn = columns[active.column];
        if (!command || !row || !priceColumn) {
            return;
        }
        // A held key acts on the range once. Focus is back on the cell after a copy or a paste, so
        // the repeats reach the grid.
        if (event.repeat && ['copy', 'paste', 'remove', 'fill'].includes(command.kind)) {
            event.preventDefault();
            return;
        }
        // Copy and paste keep the key's default: the browser copies from or pastes into the text
        // field that the key moved focus to.
        if (command.kind === 'copy' || command.kind === 'paste') {
            throughTextField(command.kind === 'copy' ? copyText(range, contentAt) : undefined);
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
                    applyRange(fillChanges(range, command.direction, contentAt, rangeCell), 'fill')
                );
            case 'edit':
            case 'type':
                if (editing.editable(row, priceColumn)) {
                    const initial =
                        command.kind === 'type' ? command.text : editing.value(row, priceColumn).text;
                    setEdit({ ...active, initial });
                }
        }
    };

    /**
     * Commits the edit and moves to the next cell. Returns whether it moved: past the end of a row,
     * Tab keeps its default and leaves the grid from the edited cell.
     */
    const commit = (row: PriceEditorRow, priceColumn: PriceColumn, text: string, key: CommitKey) => {
        if (!edit) {
            return false;
        }
        editing.commit(row, priceColumn, text);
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
            aria-rowcount={rows.length + 1}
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
                {rows.map((row, rowIndex) => (
                    <TableRow key={row.key} className="hover:bg-transparent" data-row={row.key}>
                        <TableCell role="rowheader" className="max-w-56">
                            {row.minQuantity === 1 ? (
                                <div className="flex items-start justify-between gap-2">
                                    <VariantName variant={row.variant} />
                                    {row.tiers.length > 0 && (
                                        <TierToggle
                                            row={row}
                                            shown={tiersShown(row.variant.id)}
                                            onToggle={() => onToggleTiers(row.variant.id)}
                                        />
                                    )}
                                </div>
                            ) : (
                                <TierName row={row} />
                            )}
                        </TableCell>
                        {columns.map((priceColumn, columnIndex) => {
                            const cell = priceColumn.cells.get(row.key);
                            const position = { row: rowIndex, column: columnIndex };
                            const current = rowIndex === active.row && columnIndex === active.column;
                            const selected = spans && inRange(range, rowIndex, columnIndex);
                            const draft = editing.draft(row, priceColumn);
                            const problem = editing.problem(row, priceColumn);
                            const editable = editing.editable(row, priceColumn);
                            const editingThis = edit?.row === rowIndex && edit.column === columnIndex;
                            const variantName = row.variant.name;
                            const listName = priceColumn.list.name;
                            const minQuantity = row.minQuantity;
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
                                            onSelectionChange({ active, extent: position });
                                            cellElement(active)?.focus({ preventScroll: true });
                                        } else {
                                            onSelectionChange({ active: position, extent: position });
                                        }
                                    }}
                                    onFocus={event => {
                                        if (event.target !== event.currentTarget) {
                                            return;
                                        }
                                        // Focus that comes back to the focused cell keeps its range.
                                        if (!current) {
                                            onSelectionChange({ active: position, extent: position });
                                        }
                                        onFocusCell({ rowKey: row.key, listId: priceColumn.list.id });
                                    }}
                                    onDoubleClick={() => {
                                        if (editable && !editingThis) {
                                            const initial = editing.value(row, priceColumn).text;
                                            setEdit({ ...position, initial });
                                        }
                                    }}
                                >
                                    {editingThis ? (
                                        <PriceCellInput
                                            initial={edit.initial}
                                            type={editing.value(row, priceColumn).type}
                                            list={priceColumn.list}
                                            label={
                                                minQuantity === 1
                                                    ? t`Price of ${variantName} in ${listName}`
                                                    : t`Price of ${variantName} in ${listName}, from quantity ${minQuantity}`
                                            }
                                            onCommit={(text, key) => commit(row, priceColumn, text, key)}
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
                                                invalid={editing.invalid(row, priceColumn)}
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

/**
 * Copies or pastes through a text field that exists only while the key is down. Every browser
 * copies from and pastes into a focused text field without asking for a permission, also where it
 * fires no clipboard event on a grid cell. Focus goes back to the cell right after, and the field
 * is gone again. `copied` is the text to copy; without it the field takes a paste.
 */
function clipboardField(
    host: HTMLElement,
    label: string,
    copied: string | undefined,
    returnFocus: () => void,
    onPaste: (text: string) => void,
) {
    const field = document.createElement('textarea');
    field.setAttribute('aria-label', label);
    field.tabIndex = -1;
    field.className = 'pointer-events-none fixed start-0 top-0 size-px resize-none opacity-0';
    field.value = copied ?? '';
    let ended = false;
    const end = (focusBack: boolean) => {
        if (!ended) {
            ended = true;
            if (focusBack) {
                returnFocus();
            }
            field.remove();
        }
    };
    field.addEventListener('copy', event => {
        // The whole range goes on the clipboard, whatever part of it the browser selected.
        event.clipboardData?.setData('text/plain', field.value);
        event.preventDefault();
        end(true);
    });
    field.addEventListener('paste', event => {
        event.preventDefault();
        const text = event.clipboardData?.getData('text/plain') ?? '';
        end(true);
        onPaste(text);
    });
    // When the browser copied or pasted nothing, releasing the key ends it.
    field.addEventListener('keyup', () => end(true));
    // Focus that the operator moved elsewhere stays there.
    field.addEventListener('blur', () => end(false));
    host.append(field);
    field.focus({ preventScroll: true });
    if (copied !== undefined) {
        field.select();
    }
}

type RangeAction = 'paste' | 'fill' | 'remove';

/** The id of the message a range action shows, so that the next one replaces it. */
const RANGE_TOAST = 'price-editor-range';

function readOnlyNote(readOnly: number) {
    return plural(readOnly, { one: '# cell was read-only', other: '# cells were read-only' });
}
