import { describe, expect, it } from 'vitest';

import { afterCommit, clampSelection, gridCommand, inRange, rangeCells, rangeOf } from './grid-navigation.js';

const size = { rows: 3, columns: 4 };
const at = { row: 1, column: 1 };
const single = { active: at, extent: at };
const command = (key: string, modifiers: Record<string, boolean> = {}, rtl = false) =>
    gridCommand({ key, ...modifiers }, single, size, rtl);

describe('gridCommand', () => {
    it('moves one cell with the arrows, and stops at the edges', () => {
        expect(command('ArrowUp')).toEqual({ kind: 'move', to: { row: 0, column: 1 } });
        expect(command('ArrowRight')).toEqual({ kind: 'move', to: { row: 1, column: 2 } });
        expect(
            gridCommand(
                { key: 'ArrowDown' },
                { active: { row: 2, column: 0 }, extent: { row: 2, column: 0 } },
                size,
                false,
            ),
        ).toEqual({
            kind: 'move',
            to: { row: 2, column: 0 },
        });
    });

    it('mirrors left and right in a right-to-left layout', () => {
        expect(command('ArrowRight', {}, true)).toEqual({ kind: 'move', to: { row: 1, column: 0 } });
        expect(command('ArrowLeft', {}, true)).toEqual({ kind: 'move', to: { row: 1, column: 2 } });
    });

    it('goes to the ends of the row, and of the grid with Ctrl or Cmd', () => {
        expect(command('Home')).toEqual({ kind: 'move', to: { row: 1, column: 0 } });
        expect(command('End', { metaKey: true })).toEqual({ kind: 'move', to: { row: 2, column: 3 } });
    });

    it('edits with Enter or F2, and with the first character typed', () => {
        expect(command('Enter')).toEqual({ kind: 'edit' });
        expect(command('F2')).toEqual({ kind: 'edit' });
        expect(command('7')).toEqual({ kind: 'type', text: '7' });
        expect(command('%')).toEqual({ kind: 'type', text: '%' });
        expect(command('a')).toBeUndefined();
        expect(command('7', { ctrlKey: true })).toBeUndefined();
    });

    it('removes with Delete or Backspace, undoes, redoes and turns the page', () => {
        expect(command('Delete')).toEqual({ kind: 'remove' });
        expect(command('Backspace')).toEqual({ kind: 'remove' });
        expect(command('z', { ctrlKey: true })).toEqual({ kind: 'undo' });
        expect(command('Z', { metaKey: true, shiftKey: true })).toEqual({ kind: 'redo' });
        expect(command('y', { ctrlKey: true })).toEqual({ kind: 'redo' });
        expect(command('PageDown')).toEqual({ kind: 'page', step: 1 });
    });

    it('moves the far corner of the range with Shift, and keeps the focused cell', () => {
        const range = { active: at, extent: { row: 2, column: 2 } };
        expect(gridCommand({ key: 'ArrowRight', shiftKey: true }, range, size, false)).toEqual({
            kind: 'extend',
            to: { row: 2, column: 3 },
        });
        expect(gridCommand({ key: 'Home', shiftKey: true, ctrlKey: true }, range, size, false)).toEqual({
            kind: 'extend',
            to: { row: 0, column: 0 },
        });
        // Without Shift an arrow moves from the focused cell, not from the far corner
        expect(gridCommand({ key: 'ArrowUp' }, range, size, false)).toEqual({
            kind: 'move',
            to: { row: 0, column: 1 },
        });
        // Shift with % types a discount
        expect(command('%', { shiftKey: true })).toEqual({ kind: 'type', text: '%' });
    });

    it('copies, pastes and fills with Ctrl or Cmd, and leaves Shift to the browser', () => {
        expect(command('c', { metaKey: true })).toEqual({ kind: 'copy' });
        expect(command('v', { ctrlKey: true })).toEqual({ kind: 'paste' });
        expect(command('d', { ctrlKey: true })).toEqual({ kind: 'fill', direction: 'down' });
        expect(command('R', { metaKey: true })).toEqual({ kind: 'fill', direction: 'right' });
        // Shift, Alt and F5 keep the browser's own reload and bookmark keys
        expect(command('r', { metaKey: true, shiftKey: true })).toBeUndefined();
        expect(command('R', { ctrlKey: true, shiftKey: true })).toBeUndefined();
        expect(command('d', { ctrlKey: true, shiftKey: true })).toBeUndefined();
        expect(command('r', { ctrlKey: true, altKey: true })).toBeUndefined();
        expect(command('F5')).toBeUndefined();
        expect(command('r')).toBeUndefined();
        expect(command('c', { ctrlKey: true, altKey: true })).toBeUndefined();
        expect(command('d')).toBeUndefined();
    });
});

describe('ranges', () => {
    it('spans the focused cell and the far corner in any direction', () => {
        const range = rangeOf({ active: { row: 2, column: 1 }, extent: { row: 0, column: 3 } });
        expect(range).toEqual({ top: 0, left: 1, bottom: 2, right: 3 });
        expect(inRange(range, 1, 2)).toBe(true);
        expect(inRange(range, 1, 0)).toBe(false);
        expect(rangeCells({ top: 0, left: 1, bottom: 1, right: 2 })).toEqual([
            { row: 0, column: 1 },
            { row: 0, column: 2 },
            { row: 1, column: 1 },
            { row: 1, column: 2 },
        ]);
    });
});

describe('clampSelection', () => {
    it('keeps the focused cell and the far corner inside a smaller page', () => {
        const selection = { active: { row: 1, column: 2 }, extent: { row: 24, column: 4 } };
        expect(clampSelection(selection, { rows: 10, columns: 3 })).toEqual({
            active: { row: 1, column: 2 },
            extent: { row: 9, column: 2 },
        });
        expect(clampSelection(selection, { rows: 0, columns: 0 })).toEqual({
            active: { row: 0, column: 0 },
            extent: { row: 0, column: 0 },
        });
    });
});

describe('afterCommit', () => {
    it('goes down after Enter, and stays on the last row', () => {
        expect(afterCommit('Enter', false, at, size)).toEqual({ row: 2, column: 1 });
        expect(afterCommit('Enter', false, { row: 2, column: 1 }, size)).toEqual({ row: 2, column: 1 });
    });

    it('goes along the row after Tab, and leaves the grid past its ends', () => {
        expect(afterCommit('Tab', false, at, size)).toEqual({ row: 1, column: 2 });
        expect(afterCommit('Tab', true, at, size)).toEqual({ row: 1, column: 0 });
        expect(afterCommit('Tab', false, { row: 1, column: 3 }, size)).toBeUndefined();
    });
});
