import { describe, expect, it } from 'vitest';

import { type BasePriceSummary, getBasePriceOverview } from './base-price-summary.js';

const price = (
    currencyCode: string,
    amount: number | null,
    storeId: string | null = null,
): BasePriceSummary => ({
    currencyCode,
    price: amount,
    storeId,
});

describe('getBasePriceOverview', () => {
    it('gives one price per currency, in the order of the server', () => {
        expect(
            getBasePriceOverview([price('EUR', 1000), price('USD', 1200)], { severalStores: true }),
        ).toEqual({
            prices: [
                { currencyCode: 'EUR', lowest: 1000, highest: 1000 },
                { currencyCode: 'USD', lowest: 1200, highest: 1200 },
            ],
            missing: [],
        });
    });

    it('gives the range of the prices when several Stores have their own', () => {
        const summaries = [price('EUR', 1000), price('EUR', 1500, '1'), price('EUR', 800, '2')];
        expect(getBasePriceOverview(summaries, { severalStores: true }).prices).toEqual([
            { currencyCode: 'EUR', lowest: 800, highest: 1500 },
        ]);
    });

    it("gives the Store's own price instead of the global default with one Store", () => {
        const summaries = [price('EUR', 1000), price('EUR', 1500, '1'), price('USD', 900)];
        expect(getBasePriceOverview(summaries, { severalStores: false }).prices).toEqual([
            { currencyCode: 'EUR', lowest: 1500, highest: 1500 },
            { currencyCode: 'USD', lowest: 900, highest: 900 },
        ]);
    });

    it('names a currency in which a Store lacks the price once, also next to the price of another Store', () => {
        const summaries = [price('CHF', 1100, '1'), price('CHF', null, '2'), price('CHF', null, '3')];
        expect(getBasePriceOverview(summaries, { severalStores: true })).toEqual({
            prices: [{ currencyCode: 'CHF', lowest: 1100, highest: 1100 }],
            missing: ['CHF'],
        });
    });

    it('keeps a price of zero', () => {
        expect(getBasePriceOverview([price('EUR', 0)], { severalStores: false })).toEqual({
            prices: [{ currencyCode: 'EUR', lowest: 0, highest: 0 }],
            missing: [],
        });
    });
});
