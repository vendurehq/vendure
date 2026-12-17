import { describe, expect, it } from 'vitest';

import { afterCommit, gridCommand } from './grid-navigation.js';

const size = { rows: 3, columns: 4 };
const at = { row: 1, column: 1 };
const command = (key: string, modifiers: Record<string, boolean> = {}, rtl = false) =>
    gridCommand({ key, ...modifiers }, at, size, rtl);

describe('gridCommand', () => {
    it('moves one cell with the arrows, and stops at the edges', () => {
        expect(command('ArrowUp')).toEqual({ kind: 'move', to: { row: 0, column: 1 } });
        expect(command('ArrowRight')).toEqual({ kind: 'move', to: { row: 1, column: 2 } });
        expect(gridCommand({ key: 'ArrowDown' }, { row: 2, column: 0 }, size, false)).toEqual({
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
