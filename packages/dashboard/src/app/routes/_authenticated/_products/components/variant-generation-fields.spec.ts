import { describe, expect, it } from 'vitest';

import {
    buildVariantPriceAndStock,
    isValidStockOnHand,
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

    // Leaving an amount blank must not make the product free.
    it('omits empty amounts and keeps an explicit zero', () => {
        const pricing = { currencyCode: 'USD', stockLocation: undefined, sendsStock: false } as const;
        expect(buildVariantPriceAndStock({ price: '', stock: '' }, pricing)).toEqual({
            copyPricesToListedStores: false,
        });
        expect(buildVariantPriceAndStock({ price: '0', stock: '' }, pricing)).toEqual({
            copyPricesToListedStores: false,
            prices: [{ currencyCode: 'USD', price: 0 }],
        });
    });

    it('writes to a known stock location, including an explicit zero', () => {
        const pricing = {
            currencyCode: 'EUR',
            stockLocation: { id: '2', name: 'Vienna' },
            sendsStock: true,
        } as const;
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

    it('sends plain stock for the server’s default location when there are several', () => {
        const pricing = { currencyCode: 'EUR', stockLocation: undefined, sendsStock: true } as const;
        expect(buildVariantPriceAndStock(fields, pricing)).toEqual({
            copyPricesToListedStores: false,
            prices: [{ currencyCode: 'EUR', price: 1250 }],
            stockOnHand: 4,
        });
        expect(buildVariantPriceAndStock({ price: '', stock: '' }, pricing)).toEqual({
            copyPricesToListedStores: false,
        });
    });

    it('sends the picked currency and omits stock without a stock location', () => {
        const pricing = { currencyCode: 'USD', stockLocation: undefined, sendsStock: false } as const;
        expect(buildVariantPriceAndStock(fields, pricing)).toEqual({
            copyPricesToListedStores: false,
            prices: [{ currencyCode: 'USD', price: 1250 }],
        });
    });

    it('sends no price while no currency is known', () => {
        const pricing = { currencyCode: undefined, stockLocation: undefined, sendsStock: false } as const;
        expect(buildVariantPriceAndStock(fields, pricing)).toEqual({ copyPricesToListedStores: false });
    });
});

describe('isValidStockOnHand', () => {
    it.each(['', '0', '4', '120'])('accepts %j', value => {
        expect(isValidStockOnHand(value)).toBe(true);
    });

    it.each(['-3', '1.5', 'abc', '1e400'])('rejects %j', value => {
        expect(isValidStockOnHand(value)).toBe(false);
    });
});
