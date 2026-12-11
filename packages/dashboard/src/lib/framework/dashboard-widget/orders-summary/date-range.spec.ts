import { TZDate } from '@date-fns/tz';
import { describe, expect, it } from 'vitest';
import { previousPeriod } from './date-range.js';

describe('previous metrics period', () => {
    it.each([5, 6, 7])('uses full Santiago calendar days starting September %s', day => {
        const from = new TZDate(2026, 8, day, 0, 0, 0, 'America/Santiago');
        const to = new TZDate(2026, 8, 7, 23, 59, 59, 999, 'America/Santiago');
        const previous = previousPeriod(from, to);
        expect(previous.from.getHours()).toBe(day === 7 ? 1 : 0);
        expect(previous.to.getHours()).toBe(23);
        expect(previous.to.getDate()).toBe(day - 1);
    });
});
