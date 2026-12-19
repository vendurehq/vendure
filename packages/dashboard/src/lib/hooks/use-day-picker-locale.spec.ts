import { describe, expect, it, vi } from 'vitest';

import { resolveDayPickerLocale } from './use-day-picker-locale.js';

vi.mock('react-day-picker/locale', async importOriginal => ({
    ...(await importOriginal<typeof import('react-day-picker/locale')>()),
    helper: () => undefined,
}));

describe('resolveDayPickerLocale', () => {
    it.each([
        ['he-IL', 'he'],
        ['ar-SA', 'ar-SA'],
        ['ar-AE', 'ar'],
        ['en-GB', 'en-GB'],
        ['pt-PT', 'pt'],
        ['zh-Hant', 'zh-TW'],
        ['zh-Hant-HK', 'zh-HK'],
        ['fa', 'fa-IR'],
    ])('resolves %s to %s', async (input, expected) => {
        expect((await resolveDayPickerLocale(input))?.code).toBe(expected);
    });

    it.each([undefined, 'en', 'en-US', 'zz-ZZ', 'en_US'])('uses the default for %s', async locale => {
        expect(await resolveDayPickerLocale(locale)).toBeUndefined();
    });
});
