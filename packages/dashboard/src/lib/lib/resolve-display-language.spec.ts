import { describe, expect, it } from 'vitest';

import { resolveDisplayLanguage } from './resolve-display-language.js';

// #6417 — use the browser's preferred language before Dashboard sign-in
describe('resolveDisplayLanguage', () => {
    const availableLanguages = ['he', 'ar', 'de', 'en', 'es', 'zh_Hans', 'zh_Hant', 'pt_BR', 'pt_PT', 'fr'];

    function resolve(preferredLanguages: string[], defaultLanguage = 'en', fallbackLanguage?: string) {
        return resolveDisplayLanguage({
            preferredLanguages,
            fallbackLanguage,
            availableLanguages,
            defaultLanguage,
        });
    }

    it('matches the first preferred language which is configured', () => {
        expect(resolve(['he-IL', 'en-US'])).toBe('he');
        expect(resolve(['xx-XX', 'fr-FR', 'de-DE'])).toBe('fr');
    });

    it('matches a base language when the region is not configured', () => {
        expect(resolve(['de-AT'])).toBe('de');
        expect(resolve(['es-MX'])).toBe('es');
    });

    it('matches configured region variants exactly', () => {
        expect(resolve(['pt-PT'])).toBe('pt_PT');
        expect(resolve(['pt-BR'])).toBe('pt_BR');
    });

    it('matches script tags to the script language', () => {
        expect(resolve(['zh-Hant-TW'])).toBe('zh_Hant');
        expect(resolve(['zh-Hans-CN'])).toBe('zh_Hans');
    });

    it('matches region-only Chinese tags by their implied script', () => {
        expect(resolve(['zh-TW'])).toBe('zh_Hant');
        expect(resolve(['zh-HK'])).toBe('zh_Hant');
        expect(resolve(['zh-CN'])).toBe('zh_Hans');
        expect(resolve(['zh-SG'])).toBe('zh_Hans');
    });

    it('falls back to the configured default when nothing matches', () => {
        expect(resolve(['xx-XX', 'yy'])).toBe('en');
        expect(resolve(['xx-XX'], 'de')).toBe('de');
        expect(resolve([])).toBe('en');
    });

    it('uses the single fallback language when the preferred list is empty', () => {
        expect(resolve([], 'en', 'he-IL')).toBe('he');
        expect(resolve(['', '  '], 'en', 'zh-TW')).toBe('zh_Hant');
    });

    it('ignores malformed tags and keeps trying later preferences', () => {
        expect(resolve(['not a tag!', 'de-DE'])).toBe('de');
    });

    it('accepts a configured variant of the base language', () => {
        expect(resolve(['pt'])).toBe('pt_BR');
        // The configured default wins when it is a variant of the base language
        expect(resolve(['pt'], 'pt_PT')).toBe('pt_PT');
    });

    it('does not match a language which is not configured', () => {
        expect(
            resolveDisplayLanguage({
                preferredLanguages: ['he-IL'],
                availableLanguages: ['en', 'de'],
                defaultLanguage: 'de',
            }),
        ).toBe('de');
    });
});
