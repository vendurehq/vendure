/** A cell of the grid, counted from the first variant and the first price list. */
export interface GridPosition {
    row: number;
    column: number;
}

/**
 * The focused cell, and the far corner of the range that it spans. A single cell has both at the
 * same place. Shift with an arrow or a click moves the far corner, and focus stays where it is.
 */
export interface GridSelection {
    active: GridPosition;
    extent: GridPosition;
}

/** The first cell of the grid, before the operator moves. */
export const firstCell: GridSelection = { active: { row: 0, column: 0 }, extent: { row: 0, column: 0 } };

/**
 * The selection inside a grid of a size. A page with fewer rows or columns than the last keeps the
 * tab stop and the range on its last row and column.
 */
export function clampSelection(
    { active, extent }: GridSelection,
    size: { rows: number; columns: number },
): GridSelection {
    const clamp = (at: GridPosition) => ({
        row: Math.min(at.row, Math.max(size.rows - 1, 0)),
        column: Math.min(at.column, Math.max(size.columns - 1, 0)),
    });
    return { active: clamp(active), extent: clamp(extent) };
}

/** A rectangle of cells, from its first row and column to its last, both included. */
export interface GridRange {
    top: number;
    left: number;
    bottom: number;
    right: number;
}

/** The rectangle between the focused cell and the far corner. */
export function rangeOf({ active, extent }: GridSelection): GridRange {
    return {
        top: Math.min(active.row, extent.row),
        left: Math.min(active.column, extent.column),
        bottom: Math.max(active.row, extent.row),
        right: Math.max(active.column, extent.column),
    };
}

export function inRange(range: GridRange, row: number, column: number) {
    return row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
}

/** The cells of a range, row by row. */
export function rangeCells(range: GridRange): GridPosition[] {
    const cells: GridPosition[] = [];
    for (let row = range.top; row <= range.bottom; row++) {
        for (let column = range.left; column <= range.right; column++) {
            cells.push({ row, column });
        }
    }
    return cells;
}

/** The keys of a keyboard event that the grid reads. */
export interface GridKey {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
}

/** What a key does on a cell that is not being edited. */
export type GridCommand =
    | { kind: 'move'; to: GridPosition }
    | { kind: 'extend'; to: GridPosition }
    | { kind: 'edit' }
    | { kind: 'type'; text: string }
    | { kind: 'remove' }
    | { kind: 'copy' }
    | { kind: 'paste' }
    | { kind: 'fill'; direction: 'down' | 'right' }
    | { kind: 'undo' }
    | { kind: 'redo' }
    | { kind: 'page'; step: -1 | 1 };

/** Characters that start an edit and replace the value: digits, a decimal separator, `%`. */
const TYPED = /^[\d.,%]$/;

/**
 * The command of a key on a cell. Arrows move one cell (mirrored right to left), Home and End go
 * to the row's ends, and with Ctrl or Cmd to the grid's. With Shift they move the far corner of
 * the range instead. Enter and F2 edit, a digit starts an edit with that digit, Delete and
 * Backspace remove the stored entries of the range. Ctrl or Cmd with C copies the range, with V
 * pastes, with D fills down and with R fills right. With Z it undoes, and with Shift or Y it
 * redoes. Page Up and Page Down turn the page.
 */
export function gridCommand(
    event: GridKey,
    selection: GridSelection,
    size: { rows: number; columns: number },
    rtl: boolean,
): GridCommand | undefined {
    const control = !!(event.ctrlKey || event.metaKey);
    const lastRow = Math.max(size.rows - 1, 0);
    const lastColumn = Math.max(size.columns - 1, 0);
    const shift = !!event.shiftKey;
    const at = shift ? selection.extent : selection.active;
    const move = (to: GridPosition): GridCommand => ({ kind: shift ? 'extend' : 'move', to });
    const right = rtl ? -1 : 1;
    const clamp = (column: number) => Math.min(Math.max(column, 0), lastColumn);
    if (control && !event.altKey) {
        switch (event.key.toLowerCase()) {
            case 'z':
                return shift ? { kind: 'redo' } : { kind: 'undo' };
            case 'y':
                return { kind: 'redo' };
            case 'c':
                return shift ? undefined : { kind: 'copy' };
            case 'v':
                return { kind: 'paste' };
            // Shift keeps the browser's own shortcuts, such as a hard reload.
            case 'd':
                return shift ? undefined : { kind: 'fill', direction: 'down' };
            case 'r':
                return shift ? undefined : { kind: 'fill', direction: 'right' };
        }
    }
    switch (event.key) {
        case 'ArrowUp':
            return move({ row: Math.max(at.row - 1, 0), column: at.column });
        case 'ArrowDown':
            return move({ row: Math.min(at.row + 1, lastRow), column: at.column });
        case 'ArrowLeft':
            return move({ row: at.row, column: clamp(at.column - right) });
        case 'ArrowRight':
            return move({ row: at.row, column: clamp(at.column + right) });
        case 'Home':
            return move({ row: control ? 0 : at.row, column: 0 });
        case 'End':
            return move({ row: control ? lastRow : at.row, column: lastColumn });
        case 'PageUp':
            return { kind: 'page', step: -1 };
        case 'PageDown':
            return { kind: 'page', step: 1 };
        case 'Enter':
        case 'F2':
            return { kind: 'edit' };
        case 'Delete':
        case 'Backspace':
            return { kind: 'remove' };
    }
    if (!control && !event.altKey && TYPED.test(event.key)) {
        return { kind: 'type', text: event.key };
    }
}

/**
 * Where focus goes after an edit is committed: Enter goes down, Tab goes to the next cell in
 * reading order and Shift+Tab to the previous one. Undefined when Tab leaves the row's last
 * cell, so the browser moves focus out of the grid.
 */
export function afterCommit(
    key: 'Enter' | 'Tab',
    shift: boolean,
    at: GridPosition,
    size: { rows: number; columns: number },
): GridPosition | undefined {
    if (key === 'Enter') {
        return { row: Math.min(at.row + 1, Math.max(size.rows - 1, 0)), column: at.column };
    }
    const column = at.column + (shift ? -1 : 1);
    return column >= 0 && column < size.columns ? { row: at.row, column } : undefined;
}
