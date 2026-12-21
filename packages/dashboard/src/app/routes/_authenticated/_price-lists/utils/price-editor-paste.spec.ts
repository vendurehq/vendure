import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import type { GridPosition } from './grid-navigation.js';
import type { Draft, DraftChange } from './price-editor-drafts.js';
import {
    changeText,
    copyText,
    fillChanges,
    pastedCounts,
    pasteChanges,
    readClipboard,
    removeChanges,
    type RangeCell,
} from './price-editor-paste.js';

const base: VariantPriceList = {
    id: 'eu-base',
    name: 'EUR base',
    code: 'base-eur',
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: { kind: 'STORE', storeId: 'eu', sellerId: null },
    isBase: true,
    marketIds: [],
    priority: 0,
    pricesIncludeTax: null,
    targets: [{ type: 'public', targetId: null }],
    enabled: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
};
const sale: VariantPriceList = { ...base, id: 'sale', name: 'Sale', code: 'sale', isBase: false };

const size = { rows: 3, columns: 2 };
const fixed = (value: string): DraftChange => ({ kind: 'set', type: 'FIXED_PRICE', value });
const discount = (value: string): DraftChange => ({ kind: 'set', type: 'PERCENTAGE_DISCOUNT', value });
const remove: DraftChange = { kind: 'remove' };
/** Column 0 is a base list with fixed prices, column 1 a sale list whose cells hold discounts. */
const editable = ({ column }: GridPosition): RangeCell =>
    column === 0 ? { editable: true, type: 'FIXED_PRICE' } : { editable: true, type: 'PERCENTAGE_DISCOUNT' };
const range = (top: number, left: number, bottom = top, right = left) => ({ top, left, bottom, right });

describe('readClipboard', () => {
    it('reads tab-separated rows, without the line break after the last one', () => {
        expect(readClipboard('1.50\t20%\r\n0\t\n')).toEqual([
            ['1.50', '20%'],
            ['0', ''],
        ]);
        expect(readClipboard(' 12 ')).toEqual([['12']]);
        expect(readClipboard('')).toEqual([['']]);
    });
});

describe('copyText', () => {
    it('copies what each cell holds, a discount with % and nothing for the rest', () => {
        const contents: Record<string, DraftChange | undefined> = {
            '0:0': fixed('12.50'),
            '0:1': discount('20'),
            '1:0': remove,
            '1:1': undefined,
        };
        const text = copyText(range(0, 0, 1, 1), ({ row, column }) => contents[`${row}:${column}`]);
        expect(text).toBe('12.50\t20%\n\t');
        expect(changeText(fixed('abc'))).toBe('abc');
    });

    it('pastes back into the same cells', () => {
        const values = readClipboard(
            copyText(range(0, 0, 0, 1), ({ column }) => (column === 0 ? fixed('12.50') : discount('20'))),
        );
        expect(pasteChanges(values, range(1, 0), size, editable).changes).toEqual([
            { row: 1, column: 0, change: fixed('12.50') },
            { row: 1, column: 1, change: discount('20') },
        ]);
    });
});

describe('pasteChanges', () => {
    it('starts at the first cell of the range, and a value takes the type of its cell', () => {
        const result = pasteChanges(
            [
                ['0', '15'],
                ['9.99', '5%'],
            ],
            range(1, 0),
            size,
            editable,
        );
        expect(result.changes).toEqual([
            { row: 1, column: 0, change: fixed('0') },
            { row: 1, column: 1, change: discount('15') },
            { row: 2, column: 0, change: fixed('9.99') },
            { row: 2, column: 1, change: discount('5') },
        ]);
        expect(result).toMatchObject({ readOnly: 0, dropped: 0 });
    });

    it('fills the whole range with one value', () => {
        const result = pasteChanges([['7']], range(0, 0, 1, 0), size, editable);
        expect(result.changes).toEqual([
            { row: 0, column: 0, change: fixed('7') },
            { row: 1, column: 0, change: fixed('7') },
        ]);
    });

    it('skips blank values, and keeps a value that is not a price', () => {
        const result = pasteChanges(
            [
                ['', 'abc'],
                ['12.345', ''],
            ],
            range(0, 0),
            size,
            editable,
        );
        expect(result.changes).toEqual([
            { row: 0, column: 1, change: discount('abc') },
            { row: 1, column: 0, change: fixed('12.345') },
        ]);
    });

    it('counts the values on read-only cells and past the edges of the page', () => {
        const readOnlyFirstColumn = (at: GridPosition): RangeCell => ({
            ...editable(at),
            editable: at.column !== 0,
        });
        const result = pasteChanges(
            [
                ['1', '2', '3'],
                ['4', '5', ''],
                ['6', '7', '8'],
            ],
            range(1, 0),
            size,
            readOnlyFirstColumn,
        );
        expect(result.changes).toEqual([
            { row: 1, column: 1, change: discount('2') },
            { row: 2, column: 1, change: discount('5') },
        ]);
        // Row 1 and 2 of column 0 are read-only. "3" falls past the last column, row 3 past the last row.
        expect(result).toMatchObject({ readOnly: 2, dropped: 4 });
    });

    it('drops values past the page from a large block', () => {
        const block = Array.from({ length: 500 }, () => Array.from({ length: 20 }, () => '1'));
        const result = pasteChanges(block, range(0, 0), size, editable);
        expect(result.changes).toHaveLength(size.rows * size.columns);
        expect(result.dropped).toBe(500 * 20 - size.rows * size.columns);
    });
});

describe('pastedCounts', () => {
    const draft = (list: VariantPriceList, change: DraftChange): Draft => ({
        key: `${list.id}:v1:1`,
        list,
        variant: { id: 'v1', name: 'Variant', storeIds: [] },
        minQuantity: 1,
        read: undefined,
        change,
    });

    it('counts the prices it changed, and the values that are not prices', () => {
        const applied = [
            draft(base, fixed('1,234.50')),
            draft(sale, discount('20')),
            // Back at the stored price
            undefined,
            draft(base, fixed('abc')),
            draft(sale, discount('120')),
        ];
        expect(pastedCounts(applied, 2)).toEqual({ prices: 3, invalid: 2 });
    });

    it('counts nothing when no cell changed', () => {
        expect(pastedCounts([], 2)).toEqual({ prices: 0, invalid: 0 });
    });
});

describe('fillChanges', () => {
    const contents: Record<string, DraftChange | undefined> = {
        '0:0': fixed('10'),
        '0:1': remove,
        '1:0': undefined,
        '1:1': discount('20'),
    };
    const contentAt = ({ row, column }: GridPosition) => contents[`${row}:${column}`];

    it('fills down each column from the first row, a removal included', () => {
        const result = fillChanges(range(0, 0, 2, 1), 'down', contentAt, editable);
        expect(result.changes).toEqual([
            { row: 1, column: 0, change: fixed('10') },
            { row: 2, column: 0, change: fixed('10') },
            { row: 1, column: 1, change: remove },
            { row: 2, column: 1, change: remove },
        ]);
    });

    it('fills right along each row from the first column, and skips a row whose first cell holds nothing', () => {
        const result = fillChanges(range(0, 0, 1, 1), 'right', contentAt, editable);
        // A fixed price in a cell that holds discounts stays a fixed price: the fill copies the value as it is.
        expect(result.changes).toEqual([{ row: 0, column: 1, change: fixed('10') }]);
    });

    it('counts read-only cells, and copies a value that is not a price as it is', () => {
        const readOnlyLastRow = (at: GridPosition): RangeCell => ({
            ...editable(at),
            editable: at.row !== 2,
        });
        const result = fillChanges(range(0, 0, 2, 0), 'down', () => fixed('1.234'), readOnlyLastRow);
        expect(result.changes).toEqual([{ row: 1, column: 0, change: fixed('1.234') }]);
        expect(result.readOnly).toBe(1);
    });

    it('fills nothing from a single row', () => {
        expect(fillChanges(range(0, 0, 0, 1), 'down', contentAt, editable).changes).toEqual([]);
    });
});

describe('removeChanges', () => {
    it('removes every editable cell of the range, and counts the read-only ones', () => {
        const readOnlySecondColumn = (at: GridPosition): RangeCell => ({
            ...editable(at),
            editable: at.column === 0,
        });
        const result = removeChanges(range(0, 0, 1, 1), readOnlySecondColumn);
        expect(result.changes).toEqual([
            { row: 0, column: 0, change: remove },
            { row: 1, column: 0, change: remove },
        ]);
        expect(result.readOnly).toBe(2);
    });
});
