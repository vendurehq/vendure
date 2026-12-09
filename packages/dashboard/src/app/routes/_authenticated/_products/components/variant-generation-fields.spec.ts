import { describe, expect, it } from 'vitest';

import { resolveVariantLanguageCode } from './variant-generation-fields.js';

describe('resolveVariantLanguageCode', () => {
    it('prefers the active Market language over Store and fallback languages', () => {
        expect(
            resolveVariantLanguageCode({
                marketLanguageCode: 'de',
                storeLanguageCode: 'fr',
                contentLanguage: 'es',
                availableLanguages: ['it'],
            }),
        ).toBe('de');
    });

    it('falls back to the Store language when Market is undefined', () => {
        expect(
            resolveVariantLanguageCode({
                marketLanguageCode: undefined,
                storeLanguageCode: 'fr',
                contentLanguage: 'es',
                availableLanguages: ['it'],
            }),
        ).toBe('fr');
    });

    it('falls back to contentLanguage when both Market and Store are undefined (Seller-without-Store or Global scope)', () => {
        expect(
            resolveVariantLanguageCode({
                marketLanguageCode: undefined,
                storeLanguageCode: undefined,
                contentLanguage: 'de',
                availableLanguages: ['fr'],
            }),
        ).toBe('de');
    });

    it('falls back to serverConfig availableLanguages[0] and then en when contentLanguage is empty', () => {
        expect(
            resolveVariantLanguageCode({
                marketLanguageCode: undefined,
                storeLanguageCode: undefined,
                contentLanguage: '',
                availableLanguages: ['fr', 'de'],
            }),
        ).toBe('fr');

        expect(
            resolveVariantLanguageCode({
                marketLanguageCode: undefined,
                storeLanguageCode: undefined,
                contentLanguage: undefined,
                availableLanguages: [],
            }),
        ).toBe('en');
    });
});
