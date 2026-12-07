import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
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

    // The source price is 1200 EUR, including 20% tax
    async function convert(targetTaxRate: number, listPrice: number | null = null) {
        const calculateUnitPrice = vi.fn((ctx: RequestContext, variant: ProductVariant) =>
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
        const services = {
            get: (_ctx: RequestContext, _key: string, getDefault: () => unknown) => getDefault(),
            forCurrency: () => Promise.resolve({}),
            copyWithOfferPrice: () => Promise.resolve(sourceVariant),
        };
        await layer.init?.({ get: () => services } as any);
        return layer.calculateUnitPrice(
            {} as RequestContext,
            new ProductVariant({
                currencyCode: CurrencyCode.CHF,
                listPrice,
                taxRateApplied: taxRate(targetTaxRate),
            }),
            { quantity: 1, buyer: {} as any },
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
});
