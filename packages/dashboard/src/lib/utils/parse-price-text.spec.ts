import { describe, expect, it } from 'vitest';

import { decimalText, parsePriceText } from './parse-price-text.js';

const price = (text: string, precision = 2) => parsePriceText(text, 'price', precision);
const percentage = (text: string) => parsePriceText(text, 'percentage', 2);

describe('parsePriceText', () => {
    it('reads a price in minor units, and zero is a price', () => {
        expect(price('12.5')).toEqual({ ok: true, amount: 1250 });
        expect(price('12,50')).toEqual({ ok: true, amount: 1250 });
        expect(price('0')).toEqual({ ok: true, amount: 0 });
        expect(price('.5')).toEqual({ ok: true, amount: 50 });
        expect(price('5.')).toEqual({ ok: true, amount: 500 });
        expect(price('  7 ')).toEqual({ ok: true, amount: 700 });
    });

    it('reads thousands separators in either style', () => {
        expect(price('1,234.50')).toEqual({ ok: true, amount: 123450 });
        expect(price('1.234,50')).toEqual({ ok: true, amount: 123450 });
        expect(price('1,234,567')).toEqual({ ok: true, amount: 123456700 });
        expect(price('1.234.567')).toEqual({ ok: true, amount: 123456700 });
    });

    it('refuses what it cannot read without a guess', () => {
        for (const text of ['', '.', '1.2.3', '-1', '5e2', 'abc', '1,23,456', '1,234', '1.2,3.4']) {
            expect(price(text)).toEqual({ ok: false, error: 'notANumber' });
        }
    });

    it('names a comma and three digits at a precision of three or more as ambiguous', () => {
        expect(price('1,234', 3)).toEqual({ ok: false, error: 'ambiguous' });
        expect(price('1,23', 3)).toEqual({ ok: true, amount: 1230 });
        expect(percentage('1,234')).toEqual({ ok: true, amount: 1.234 });
    });

    it('refuses more decimals than the precision', () => {
        expect(price('1.001')).toEqual({ ok: false, error: 'decimals' });
        expect(price('1.001', 3)).toEqual({ ok: true, amount: 1001 });
    });

    it('reads a percentage above 0 and at most 100, with a decimal comma', () => {
        expect(percentage('20.5')).toEqual({ ok: true, amount: 20.5 });
        expect(percentage('12,5')).toEqual({ ok: true, amount: 12.5 });
        expect(percentage('100')).toEqual({ ok: true, amount: 100 });
        expect(percentage('0')).toEqual({ ok: false, error: 'percentRange' });
        expect(percentage('101')).toEqual({ ok: false, error: 'percentRange' });
        expect(percentage('')).toEqual({ ok: false, error: 'notANumber' });
    });
});

describe('parsePriceText without decimals', () => {
    it('reads one separator and three digits as grouped thousands', () => {
        expect(price('1,234', 0)).toEqual({ ok: true, amount: 1234 });
        expect(price('1.234', 0)).toEqual({ ok: true, amount: 1234 });
        expect(price('12,345,678', 0)).toEqual({ ok: true, amount: 12345678 });
    });

    it('keeps refusing the same text at one and two decimals', () => {
        expect(price('1,234', 1).ok).toBe(false);
        expect(price('1.234', 1).ok).toBe(false);
        expect(price('1,234', 2).ok).toBe(false);
        expect(price('1.234', 2).ok).toBe(false);
    });
});

describe('decimalText', () => {
    it('leaves a text with a dot as it is', () => {
        expect(decimalText('1.5', 2)).toBe('1.5');
    });
});
