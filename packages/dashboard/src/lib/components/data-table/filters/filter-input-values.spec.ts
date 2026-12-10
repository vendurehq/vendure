import { describe, expect, it } from 'vitest';
import { parseNumberFilter, toFilterInputText } from './filter-input-values.js';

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
        expect(parseNumberFilter({ gt: 5 })).toMatchObject({ operator: 'gt', value: '5' });
    });

    it('starts the value empty for isNull', () => {
        expect(parseNumberFilter({ isNull: true })).toMatchObject({ operator: 'isNull', value: '' });
    });
});
