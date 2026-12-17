import { describe, expect, it } from 'vitest';

import {
    MISSING_PRICES_PAGE_SIZE,
    previewSalesChannel,
    previewState,
    validateMissingPricesSearch,
} from './missing-prices.js';

describe('missing prices', () => {
    it('keeps a page within the 100 variants the server pages and previews in one request', () => {
        expect(MISSING_PRICES_PAGE_SIZE).toBeLessThanOrEqual(100);
    });

    it('passes only a page number and a known origin through the search', () => {
        expect(validateMissingPricesSearch({ page: '3', from: 'setup' })).toEqual({ page: 3, from: 'setup' });
        expect(validateMissingPricesSearch({ page: 1, from: 'store' })).toEqual({
            page: undefined,
            from: 'store',
        });
        expect(validateMissingPricesSearch({ page: '-2', from: 'https://example.com' })).toEqual({
            page: undefined,
            from: undefined,
        });
        expect(validateMissingPricesSearch({ page: '2.5' })).toEqual({ page: undefined, from: undefined });
    });

    it('previews in a sales channel that uses the Market by default, else one that allows it', () => {
        const swiss = { id: 'ch' };
        const web = { id: 'web', defaultMarket: { id: 'eu' }, allowedMarkets: [] };
        const app = { id: 'app', defaultMarket: swiss, allowedMarkets: [swiss] };
        const euOnly = { id: 'eu-only', defaultMarket: { id: 'eu' }, allowedMarkets: [{ id: 'eu' }] };
        expect(previewSalesChannel([web, app], 'ch')).toBe(app);
        expect(previewSalesChannel([euOnly, web], 'ch')).toBe(web);
        expect(previewSalesChannel([euOnly], 'ch')).toBeUndefined();
    });

    it('tells a real gap from a price the buyer strategy gives, such as a converted one', () => {
        expect(previewState({ status: 'MISSING', taxStatus: 'UNKNOWN' })).toEqual({ kind: 'missing' });
        expect(
            previewState({
                status: 'PRICED',
                price: 1000,
                estimatedPriceWithTax: 1081,
                taxStatus: 'ESTIMATED',
            }),
        ).toEqual({ kind: 'priced', amount: 1081, includesTax: true });
        // Without a tax estimate the gross amount is not shown, only the net price
        expect(
            previewState({
                status: 'PRICED',
                price: 1000,
                estimatedPriceWithTax: 1081,
                taxStatus: 'UNKNOWN',
            }),
        ).toEqual({ kind: 'priced', amount: 1000, includesTax: false });
        // Zero is a price
        expect(previewState({ status: 'PRICED', price: 0, taxStatus: 'UNKNOWN' })).toEqual({
            kind: 'priced',
            amount: 0,
            includesTax: false,
        });
        expect(previewState({ status: 'PRICED', taxStatus: 'UNKNOWN' })).toEqual({
            kind: 'priced',
            amount: undefined,
            includesTax: false,
        });
        expect(previewState({ status: 'UNAVAILABLE', reason: 'OUT_OF_STOCK', taxStatus: 'UNKNOWN' })).toEqual(
            {
                kind: 'unavailable',
                reason: 'OUT_OF_STOCK',
            },
        );
        // Unknown is never a missing price
        expect(previewState({ status: 'UNKNOWN', taxStatus: 'UNKNOWN' })).toEqual({ kind: 'unknown' });
        expect(previewState(undefined)).toEqual({ kind: 'unknown' });
    });
});
