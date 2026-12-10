import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it, Mock, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { TaxRate } from '../../../entity/tax-rate/tax-rate.entity';
import { ensureConfigLoaded } from '../../config-helpers';
import { composeStrategy } from '../../strategy-layer/compose-strategy';
import { ProductVariantBuyerPriceStrategy } from '../product-variant-buyer-price-strategy';

import { CurrencyConversionBuyerPriceLayer } from './currency-conversion-buyer-price-layer';
import { FixedExchangeRateProvider } from './fixed-exchange-rate-provider';

describe('CurrencyConversionBuyerPriceLayer', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    }, 60_000);

    const taxRate = (value: number) => new TaxRate({ value });

    let calculateUnitPrice: Mock;
    let copyWithOfferPrice: Mock;

    // The source price is 1200 EUR, including 20% tax
    async function convert(
        targetTaxRate: number,
        listPrice: number | null = null,
        { sellerId, forCurrency }: { sellerId?: number; forCurrency?: () => Promise<unknown> } = {},
    ) {
        calculateUnitPrice = vi.fn((ctx: RequestContext, variant: ProductVariant) =>
            variant.currencyCode === CurrencyCode.EUR
                ? {
                      price: 1200,
                      priceIncludesTax: true,
                      metadata: { appliedPriceList: { id: 1, code: 'eur' }, rule: 'x' },
                  }
                : undefined,
        );
        const layer = composeStrategy<ProductVariantBuyerPriceStrategy>(
            CurrencyConversionBuyerPriceLayer.with({
                sourceCurrencyCode: CurrencyCode.EUR,
                exchangeRateProvider: new FixedExchangeRateProvider({ EUR: { CHF: 2 } }),
            }),
            { calculateUnitPrice },
        );
        const sourceVariant = new ProductVariant({
            currencyCode: CurrencyCode.EUR,
            taxRateApplied: taxRate(20),
        });
        copyWithOfferPrice = vi.fn(() => Promise.resolve(sourceVariant));
        const services = {
            get: (_ctx: RequestContext, _key: string, getDefault: () => unknown) => getDefault(),
            forCurrency: forCurrency ?? (() => Promise.resolve({})),
            copyWithOfferPrice,
        };
        await layer.init?.({ get: () => services } as any);
        return layer.calculateUnitPrice(
            {} as RequestContext,
            new ProductVariant({
                currencyCode: CurrencyCode.CHF,
                listPrice,
                taxRateApplied: taxRate(targetTaxRate),
            }),
            { quantity: 1, buyer: {} as any, sellerId },
        );
    }

    it('keeps the tax-inclusive price for the same tax rate', async () => {
        expect(await convert(20)).toEqual({
            price: 2400,
            priceIncludesTax: true,
            metadata: { rule: 'x', convertedFrom: CurrencyCode.EUR, rate: 2 },
        });
    });

    it('converts the net price for another tax rate', async () => {
        expect(await convert(8)).toMatchObject({ price: 2000, priceIncludesTax: false });
    });

    it('does not convert a variant with a price in the currency and no buyer price', async () => {
        expect(await convert(20, 100)).toBeUndefined();
    });

    it('converts the price of a Seller offer from the lists of the Seller', async () => {
        await convert(20, null, { sellerId: 7 });

        expect(copyWithOfferPrice).toHaveBeenCalledWith({}, expect.anything(), 7, undefined);
        expect(calculateUnitPrice).toHaveBeenLastCalledWith(
            {},
            expect.anything(),
            expect.objectContaining({ sellerId: 7 }),
        );
    });

    it('gives no price for a Store without a Market in the source currency', async () => {
        const forCurrency = () => Promise.reject(new UserInputError('error.currency-not-available'));

        expect(await convert(20, null, { forCurrency })).toBeUndefined();
    });

    it('rethrows other errors from creating the source context', async () => {
        const forCurrency = () => Promise.reject(new Error('database down'));

        await expect(convert(20, null, { forCurrency })).rejects.toThrow('database down');
    });
});

describe('FixedExchangeRateProvider', () => {
    it.each([0, -1, NaN, Infinity])('throws for a rate of %s', rate => {
        expect(() => new FixedExchangeRateProvider({ EUR: { CHF: rate } })).toThrow(
            'The exchange rate from EUR to CHF must be a positive number',
        );
    });
});
