import { describe, expect, it } from 'vitest';

import { resolveDayPickerLocale } from './use-day-picker-locale.js';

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

    it.each([undefined, 'en', 'en-US', 'zz-ZZ'])('uses the default for %s', async locale => {
        expect(await resolveDayPickerLocale(locale)).toBeUndefined();
    });
});
