import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLocalFormat } from './use-local-format.js';

const displayLocale = vi.hoisted(() => ({ bcp47Tag: 'en-US' }));

vi.mock('./use-display-locale.js', () => ({ useDisplayLocale: () => displayLocale }));
vi.mock('./use-server-config.js', () => ({ useServerConfig: () => undefined }));

const now = new Date('2026-01-15T12:00:00Z');

function formatRelativeDate(date: Date | string, options?: Intl.RelativeTimeFormatOptions) {
    let result = '';
    function Probe() {
        result = useLocalFormat().formatRelativeDate(date, options);
        return null;
    }
    renderToStaticMarkup(<Probe />);
    return result;
}

// OSS-1615
describe('useLocalFormat().formatRelativeDate', () => {
    beforeEach(() => {
        displayLocale.bcp47Tag = 'en-US';
        vi.useFakeTimers();
        vi.setSystemTime(now);
    });

    afterEach(() => vi.useRealTimers());

    it.each([
        [60, 'seconds', 'minutes'],
        [3_600, 'minutes', 'hours'],
        [86_400, 'hours', 'days'],
        [2_592_000, 'days', 'months'],
        [31_536_000, 'months', 'years'],
    ] as const)('switches units at %i seconds in both directions', (seconds, previousUnit, unit) => {
        const offset = seconds * 1000;
        expect(formatRelativeDate(new Date(now.getTime() + offset - 1))).toContain(previousUnit);
        expect(formatRelativeDate(new Date(now.getTime() + offset))).toBe(`in 1 ${unit.slice(0, -1)}`);
        expect(formatRelativeDate(new Date(now.getTime() - offset + 1))).toContain(previousUnit);
        expect(formatRelativeDate(new Date(now.getTime() - offset))).toBe(`1 ${unit.slice(0, -1)} ago`);
    });

    it('uses the display locale and options for future ISO timestamps', () => {
        displayLocale.bcp47Tag = 'de-DE';
        const tomorrow = new Date(now.getTime() + 86_400_000).toISOString();
        expect(formatRelativeDate(tomorrow, { numeric: 'auto' })).toBe('morgen');
    });

    it('rounds a future date between whole hours down to the previous hour', () => {
        expect(formatRelativeDate(new Date(now.getTime() + 33_420_000))).toBe('in 9 hours');
    });

    it('keeps the existing rounding for past dates between whole units', () => {
        expect(formatRelativeDate(new Date(now.getTime() - 61_000))).toBe('2 minutes ago');
    });
});
