/** A cell of the grid, counted from the first variant and the first price list. */
export interface GridPosition {
    row: number;
    column: number;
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
    | { kind: 'edit' }
    | { kind: 'type'; text: string }
    | { kind: 'remove' }
    | { kind: 'undo' }
    | { kind: 'redo' }
    | { kind: 'page'; step: -1 | 1 };

/** Characters that start an edit and replace the value: digits, a decimal separator, `%`. */
const TYPED = /^[\d.,%]$/;

/**
 * The command of a key on a cell. Arrows move one cell (mirrored right to left), Home and End go
 * to the row's ends, and with Ctrl or Cmd to the grid's. Enter and F2 edit, a digit starts an edit
 * with that digit, Delete and Backspace remove the stored entry. Ctrl or Cmd with Z undoes, and
 * with Shift or Y redoes. Page Up and Page Down turn the page.
 */
export function gridCommand(
    event: GridKey,
    at: GridPosition,
    size: { rows: number; columns: number },
    rtl: boolean,
): GridCommand | undefined {
    const control = !!(event.ctrlKey || event.metaKey);
    const lastRow = Math.max(size.rows - 1, 0);
    const lastColumn = Math.max(size.columns - 1, 0);
    const move = (to: GridPosition) => ({ kind: 'move', to }) as const;
    const right = rtl ? -1 : 1;
    const clamp = (column: number) => Math.min(Math.max(column, 0), lastColumn);
    if (control && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'z') {
            return event.shiftKey ? { kind: 'redo' } : { kind: 'undo' };
        }
        if (key === 'y') {
            return { kind: 'redo' };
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
