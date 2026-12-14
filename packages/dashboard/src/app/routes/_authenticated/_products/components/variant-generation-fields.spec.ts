import { describe, expect, it } from 'vitest';

import { buildVariantPriceAndStock, resolveVariantLanguageCode } from './variant-generation-fields.js';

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

describe('buildVariantPriceAndStock', () => {
    const fields = { price: '1250', stock: '4' };

    it('sends a plain price and stock in a scope with a Market', () => {
        expect(
            buildVariantPriceAndStock(fields, {
                currencyCode: 'EUR',
                picksCurrency: false,
                sendsStock: true,
            }),
        ).toEqual({ price: 1250, stockOnHand: 4 });
    });

    // A global context has no Market and no default StockLocation
    it('sends the picked currency with the price, and no stock, in the global scope', () => {
        expect(
            buildVariantPriceAndStock(fields, {
                currencyCode: 'USD',
                picksCurrency: true,
                sendsStock: false,
            }),
        ).toEqual({ prices: [{ currencyCode: 'USD', price: 1250 }] });
    });

    it('sends no price while no currency is known', () => {
        expect(
            buildVariantPriceAndStock(fields, {
                currencyCode: undefined,
                picksCurrency: true,
                sendsStock: false,
            }),
        ).toEqual({});
    });
});
