import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DateRangePreset } from '@/vdb/components/ui/date-picker.js';

import { DateRangePicker } from './date-range-picker.js';

// The presets live in the dashboard wrapper and are handed to the @vendure-io/ui picker
// as a prop. Capturing that prop tests the presets the dashboard actually renders.
let capturedPresets: readonly DateRangePreset[] = [];

vi.mock('@vendure-io/ui/components/molecules/date-range-picker', () => ({
    DateRangePicker: (props: { presets: readonly DateRangePreset[] }) => {
        capturedPresets = props.presets;
        return null;
    },
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

function lastMonthOn(today: Date) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(today);
    renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <DateRangePicker dateRange={{ from: today, to: today }} onDateRangeChange={() => undefined} />
        </I18nProvider>,
    );
    const preset = capturedPresets.find(p => p.id === 'last-month');
    return typeof preset?.value === 'function' ? preset.value() : preset?.value;
}

describe('DateRangePicker "Last month" preset', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    // #6038: 30 days back is not always in the previous calendar month
    it.each([
        ['2027-03-01', '2027-02-01', '2027-02-28'],
        ['2027-03-02', '2027-02-01', '2027-02-28'],
        ['2026-12-31', '2026-11-01', '2026-11-30'],
        ['2026-03-31', '2026-02-01', '2026-02-28'],
        ['2026-05-15', '2026-04-01', '2026-04-30'],
        ['2027-01-15', '2026-12-01', '2026-12-31'],
        ['2028-03-31', '2028-02-01', '2028-02-29'],
    ])('on %s selects %s to %s', (today, from, to) => {
        const [y, m, d] = today.split('-').map(Number);
        expect(lastMonthOn(new Date(y, m - 1, d, 12))).toEqual({ from, to });
    });
});
