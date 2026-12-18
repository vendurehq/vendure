import { describe, expect, it } from 'vitest';

import { getValidityChanges } from './price-list-validity';

const at = (time: string) => new Date(`2030-01-01T${time}Z`);
const list = (validFrom: string | null, validUntil: string | null = null) => ({
    validFrom: validFrom ? at(validFrom) : null,
    validUntil: validUntil ? at(validUntil) : null,
});

describe('getValidityChanges()', () => {
    const since = at('10:00:00');
    const now = at('10:01:00');

    it('reports a list whose validity started', () => {
        const started = list('10:00:30');
        expect(getValidityChanges([started], since, now)).toEqual({ started: [started], ended: [] });
    });

    it('reports a list whose validity ended', () => {
        const ended = list('09:00:00', '10:00:30');
        expect(getValidityChanges([ended], since, now)).toEqual({ started: [], ended: [ended] });
    });

    it('reports a list which started and ended in the same window in both', () => {
        const both = list('10:00:10', '10:00:20');
        expect(getValidityChanges([both], since, now)).toEqual({ started: [both], ended: [both] });
    });

    it('reports each boundary in exactly one of two adjoining windows', () => {
        const onSince = list('10:00:00');
        const onNow = list('10:01:00');
        expect(getValidityChanges([onSince, onNow], since, now).started).toEqual([onNow]);
        expect(getValidityChanges([onSince, onNow], at('09:59:00'), since).started).toEqual([onSince]);
    });

    it('leaves out a list which started before the window, such as one edited since', () => {
        const lists = [list('09:00:00', '11:00:00'), list(null, null)];
        expect(getValidityChanges(lists, since, now)).toEqual({ started: [], ended: [] });
    });

    it('reports nothing when the clock is behind the last run', () => {
        expect(getValidityChanges([list('10:00:00', '10:00:30')], now, since)).toEqual({
            started: [],
            ended: [],
        });
    });
});
