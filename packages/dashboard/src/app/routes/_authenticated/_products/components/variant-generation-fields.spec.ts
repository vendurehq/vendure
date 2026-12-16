import { describe, expect, it } from 'vitest';

import {
    buildVariantPriceAndStock,
    isMoneyDraft,
    resolveVariantLanguageCode,
} from './variant-generation-fields.js';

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

    // OSS-1996 — leaving an amount blank must not make the product free.
    it('omits empty amounts and keeps an explicit zero', () => {
        const pricing = { currencyCode: 'USD', stockLocation: undefined } as const;
        expect(buildVariantPriceAndStock({ price: '', stock: '' }, pricing)).toEqual({
            copyPricesToListedStores: false,
        });
        expect(buildVariantPriceAndStock({ price: '0', stock: '' }, pricing)).toEqual({
            copyPricesToListedStores: false,
            prices: [{ currencyCode: 'USD', price: 0 }],
        });
    });

    it('writes to a known stock location, including an explicit zero', () => {
        const pricing = { currencyCode: 'EUR', stockLocation: { id: '2', name: 'Vienna' } } as const;
        expect(buildVariantPriceAndStock(fields, pricing)).toEqual({
            copyPricesToListedStores: false,
            prices: [{ currencyCode: 'EUR', price: 1250 }],
            stockLevels: [{ stockLocationId: '2', stockOnHand: 4 }],
        });
        expect(buildVariantPriceAndStock({ price: '', stock: '0' }, pricing)).toEqual({
            copyPricesToListedStores: false,
            stockLevels: [{ stockLocationId: '2', stockOnHand: 0 }],
        });
        expect(buildVariantPriceAndStock({ price: '', stock: '' }, pricing)).toEqual({
            copyPricesToListedStores: false,
        });
    });

    it('sends the picked currency and omits stock when no location is known', () => {
        expect(buildVariantPriceAndStock(fields, { currencyCode: 'USD', stockLocation: undefined })).toEqual({
            copyPricesToListedStores: false,
            prices: [{ currencyCode: 'USD', price: 1250 }],
        });
    });

    it('sends no price while no currency is known', () => {
        expect(
            buildVariantPriceAndStock(fields, { currencyCode: undefined, stockLocation: undefined }),
        ).toEqual({ copyPricesToListedStores: false });
    });
});

// OSS-1996 — the price input accepts partly typed amounts and nothing else.
describe('isMoneyDraft', () => {
    it.each(['', '.', '12', '12.', '.5', '12.3', '12.34', '0.00'])('accepts %j', text => {
        expect(isMoneyDraft(text, 2)).toBe(true);
    });

    it.each(['1.2.3', '..', 'abc', '1e5', '-1', '1 2', '12.345', '12.3a'])('rejects %j', text => {
        expect(isMoneyDraft(text, 2)).toBe(false);
    });

    it('limits decimals to the server precision', () => {
        expect(isMoneyDraft('12', 0)).toBe(true);
        expect(isMoneyDraft('12.', 0)).toBe(true);
        expect(isMoneyDraft('12.5', 0)).toBe(false);
        expect(isMoneyDraft('12.345', 3)).toBe(true);
    });

    it('stays fast on long input that does not match', () => {
        const start = performance.now();
        expect(isMoneyDraft(`${'1'.repeat(50_000)}.${'1'.repeat(50_000)}x`, 2)).toBe(false);
        expect(performance.now() - start).toBeLessThan(100);
    });
});
