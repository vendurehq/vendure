import { describe, expect, it } from 'vitest';

import { isUtcTimezone } from './timezone-utils';

describe('isUtcTimezone()', () => {
    it('recognises UTC names and offsets', () => {
        for (const zone of [
            'UTC',
            'Etc/UTC',
            'GMT',
            'Etc/GMT',
            'Etc/Universal',
            'Zulu',
            'Z',
            'utc',
            '+00:00',
            '00:00',
            '-00',
            '0',
        ]) {
            expect(isUtcTimezone(zone), zone).toBe(true);
        }
    });

    it('rejects other zones', () => {
        for (const zone of ['Europe/London', 'Europe/Vienna', '+01:00', '+05:30', 'local', '', undefined]) {
            expect(isUtcTimezone(zone), String(zone)).toBe(false);
        }
    });
});
