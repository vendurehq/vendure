import { describe, expect, it } from 'vitest';

import { parseFilterInputList, parseNumberFilter, toFilterInputText } from './filter-input-values.js';

describe('toFilterInputText', () => {
    it('joins an in/notIn array into comma-separated text', () => {
        expect(toFilterInputText(['1', '2'])).toBe('1, 2');
    });

    it('keeps a string', () => {
        expect(toFilterInputText('Camera')).toBe('Camera');
    });

    it('starts empty for an isNull value', () => {
        expect(toFilterInputText(true)).toBe('');
    });
});

describe('parseFilterInputList', () => {
    it('splits comma-separated text into trimmed values', () => {
        expect(parseFilterInputList('1, 2,3')).toEqual(['1', '2', '3']);
    });

    it('drops empty values', () => {
        expect(parseFilterInputList(' , 1,, ')).toEqual(['1']);
    });

    it('reverses toFilterInputText', () => {
        expect(parseFilterInputList(toFilterInputText(['Laptop', 'Tablet']))).toEqual(['Laptop', 'Tablet']);
    });
});

describe('parseNumberFilter', () => {
    it('starts a new filter at 0', () => {
        expect(parseNumberFilter(undefined)).toEqual({
            operator: 'eq',
            value: '0',
            minValue: '',
            maxValue: '',
        });
    });

    it('fills min and max from a between range', () => {
        expect(parseNumberFilter({ between: { start: 10, end: 20 } })).toEqual({
            operator: 'between',
            value: '',
            minValue: '10',
            maxValue: '20',
        });
    });

    it('fills the value of a single-value operator', () => {
        expect(parseNumberFilter({ gt: 5 })).toEqual({
            operator: 'gt',
            value: '5',
            minValue: '',
            maxValue: '',
        });
    });

    it('starts the value empty for isNull', () => {
        expect(parseNumberFilter({ isNull: true })).toEqual({
            operator: 'isNull',
            value: '',
            minValue: '',
            maxValue: '',
        });
    });
});
