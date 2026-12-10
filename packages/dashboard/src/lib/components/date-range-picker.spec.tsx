import type { DateRangePreset } from '@vendure-io/ui/components/molecules/date-range-picker';
import { FormatProvider } from '@vendure-io/ui/components/molecules/format-provider';
import type { Locale } from 'date-fns/locale';
import { ar } from 'react-day-picker/locale/ar';
import { de } from 'react-day-picker/locale/de';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DateRangePicker } from './date-range-picker.js';

const picker = vi.hoisted(() => ({ presets: [] as readonly DateRangePreset[] }));

vi.mock('@vendure-io/ui/components/molecules/date-range-picker', () => ({
    DateRangePicker: ({ presets }: { presets: readonly DateRangePreset[] }) => {
        picker.presets = presets;
        return null;
    },
}));

vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));

function renderPresets(calendarLocale?: Locale) {
    renderToStaticMarkup(
        <FormatProvider calendarLocale={calendarLocale}>
            <DateRangePicker
                dateRange={{ from: new Date(), to: new Date() }}
                onDateRangeChange={() => undefined}
            />
        </FormatProvider>,
    );
    return picker.presets;
}

function selectPreset(id: string, calendarLocale?: Locale) {
    const value = renderPresets(calendarLocale).find(preset => preset.id === id)?.value;
    return typeof value === 'function' ? value() : value;
}

describe('DateRangePicker presets', () => {
    beforeEach(() => {
        // Tuesday, 1 December 2026, at local noon
        vi.useFakeTimers({ now: new Date(2026, 11, 1, 12) });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        // English has no calendar locale to load, so the calendar draws its US English default
        { language: 'English', locale: undefined, from: '2026-11-29', to: '2026-12-05' },
        { language: 'German', locale: de, from: '2026-11-30', to: '2026-12-06' },
        { language: 'Arabic', locale: ar, from: '2026-11-28', to: '2026-12-04' },
    ])('starts "This week" like the calendar in $language', ({ locale, from, to }) => {
        expect(selectPreset('this-week', locale)).toEqual({ from, to });
    });

    it.each([
        { today: new Date(2026, 11, 31, 12), from: '2026-11-01', to: '2026-11-30' },
        { today: new Date(2026, 2, 1, 12), from: '2026-02-01', to: '2026-02-28' },
        { today: new Date(2028, 2, 1, 12), from: '2028-02-01', to: '2028-02-29' },
        { today: new Date(2027, 0, 15, 12), from: '2026-12-01', to: '2026-12-31' },
    ])('selects $from to $to as "Last month"', ({ today, from, to }) => {
        vi.setSystemTime(today);

        expect(selectPreset('last-month')).toEqual({ from, to });
    });

    it('keeps the preset labels and their message ids', () => {
        const labels = renderPresets().map(({ id, label }) => {
            const { props } = label as React.ReactElement<{ id: string; message?: string }>;
            return `${id}: ${props.message ?? ''} (${props.id})`;
        });

        expect(labels).toMatchInlineSnapshot(`
          [
            "today: Today (I6jJZu)",
            "yesterday: Yesterday (i7FRjr)",
            "last-7-days: Last 7 days (2hugF6)",
            "this-week: This week (o+NA4g)",
            "last-30-days: Last 30 days (EbB0Xo)",
            "month-to-date: Month to date (Re7fYB)",
            "this-month: This month (9uciTn)",
            "last-month: Last month (vmA89M)",
          ]
        `);
    });
});
