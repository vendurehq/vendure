import { rangeCells, type GridPosition, type GridRange } from './grid-navigation.js';
import {
    parseValue,
    typedChange,
    type Draft,
    type DraftChange,
    type EntryType,
} from './price-editor-drafts.js';

/** What a paste, a fill or a removal needs to know of a cell it reaches. */
export interface RangeCell {
    /** Whether the cell takes a change. Read-only and "Not listed" cells don't. */
    editable: boolean;
    /** The type that a value without `%` takes in the cell: that of its draft or stored entry. */
    type: EntryType;
}

/** A change to the cell at a place in the grid. */
export type CellChange = GridPosition & { change: DraftChange };

/** What a paste, a fill or a removal changes, and what it leaves out. */
export interface RangeChanges {
    changes: CellChange[];
    /** Values or removals that met a read-only cell, which keeps its price. */
    readOnly: number;
    /** Values past the last row or column of the page. */
    dropped: number;
}

function noChanges(): RangeChanges {
    return { changes: [], readOnly: 0, dropped: 0 };
}

function add(result: RangeChanges, at: GridPosition, cell: RangeCell, change: DraftChange) {
    if (cell.editable) {
        result.changes.push({ ...at, change });
    } else {
        result.readOnly++;
    }
}

/**
 * The prices that a paste changed, and the values it left in cells that are not prices. `applied`
 * holds the new draft of each cell that changed. A cell without a draft is back at its stored
 * price, so it counts as a price. A value equal to what the cell held changes nothing, so it is
 * not counted.
 */
export function pastedCounts(applied: Array<Draft | undefined>, precision: number) {
    let prices = 0;
    let invalid = 0;
    for (const draft of applied) {
        if (draft?.change.kind === 'set' && !parseValue(draft.change, draft.list, precision).ok) {
            invalid++;
        } else {
            prices++;
        }
    }
    return { prices, invalid };
}

/**
 * The rows and cells of copied text: tab-separated values, one row a line, as spreadsheets copy
 * them. The line break after the last row does not start another row.
 */
export function readClipboard(text: string): string[][] {
    const lines = text.split(/\r\n|\n|\r/);
    if (lines.length > 1 && lines.at(-1) === '') {
        lines.pop();
    }
    return lines.map(line => line.split('\t').map(value => value.trim()));
}

/** A change as it is copied: a discount ends with `%`, and a removal is blank. */
export function changeText(change: DraftChange | undefined) {
    if (change?.kind !== 'set') {
        return '';
    }
    return change.type === 'PERCENTAGE_DISCOUNT' ? `${change.value}%` : change.value;
}

/**
 * A range as tab-separated values. Each cell gives what it holds itself: its draft, or its stored
 * entry. A cell that shows an inherited price or none holds nothing, so it copies as blank.
 */
export function copyText(range: GridRange, contentAt: (at: GridPosition) => DraftChange | undefined) {
    const rows: string[] = [];
    for (let row = range.top; row <= range.bottom; row++) {
        const cells: string[] = [];
        for (let column = range.left; column <= range.right; column++) {
            cells.push(changeText(contentAt({ row, column })));
        }
        rows.push(cells.join('\t'));
    }
    return rows.join('\n');
}

/**
 * The changes of pasted values. They start at the first cell of the range, and one value fills
 * the whole range. A blank value changes nothing. A value without `%` takes the type of its cell,
 * so `20` in a discount is 20% off. A value that is not a price is kept, and the cell shows why.
 * Values that meet a read-only cell, or fall past the last row or column of the page, are counted
 * and left out.
 */
export function pasteChanges(
    values: string[][],
    range: GridRange,
    size: { rows: number; columns: number },
    cellAt: (at: GridPosition) => RangeCell,
): RangeChanges {
    const result = noChanges();
    const place = (at: GridPosition, value: string) => {
        if (!value) {
            return;
        }
        if (at.row >= size.rows || at.column >= size.columns) {
            result.dropped++;
            return;
        }
        const cell = cellAt(at);
        add(result, at, cell, typedChange(value, cell.type));
    };
    if (values.length === 1 && values[0].length === 1) {
        for (const at of rangeCells(range)) {
            place(at, values[0][0]);
        }
        return result;
    }
    for (const [row, line] of values.entries()) {
        for (const [column, value] of line.entries()) {
            place({ row: range.top + row, column: range.left + column }, value);
        }
    }
    return result;
}

/**
 * The changes of a fill: what the first row of the range holds goes down each column, or what its
 * first column holds goes along each row. That is a value or a removal. A first cell that holds
 * nothing of its own fills nothing. Read-only cells are counted and keep their price.
 */
export function fillChanges(
    range: GridRange,
    direction: 'down' | 'right',
    contentAt: (at: GridPosition) => DraftChange | undefined,
    cellAt: (at: GridPosition) => RangeCell,
): RangeChanges {
    const result = noChanges();
    const down = direction === 'down';
    const [lineStart, lineEnd] = down ? [range.left, range.right] : [range.top, range.bottom];
    const [first, last] = down ? [range.top, range.bottom] : [range.left, range.right];
    for (let line = lineStart; line <= lineEnd; line++) {
        const position = (step: number) => (down ? { row: step, column: line } : { row: line, column: step });
        const change = contentAt(position(first));
        if (!change) {
            continue;
        }
        for (let step = first + 1; step <= last; step++) {
            const at = position(step);
            add(result, at, cellAt(at), change);
        }
    }
    return result;
}

/** The removals of a range. Read-only cells are counted and keep their price. */
export function removeChanges(range: GridRange, cellAt: (at: GridPosition) => RangeCell): RangeChanges {
    const result = noChanges();
    for (const at of rangeCells(range)) {
        add(result, at, cellAt(at), { kind: 'remove' });
    }
    return result;
}
