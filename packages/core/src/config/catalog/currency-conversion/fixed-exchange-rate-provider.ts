import { CurrencyCode } from '@vendure/common/lib/generated-types';
import type { RequestContext } from '../../../api/common/request-context';
import type { ExchangeRateProvider } from './exchange-rate-provider';

/**
 * @description
 * The rates of a {@link FixedExchangeRateProvider}, as `rates[from][to]`.
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @since 4.0.0
 */
export type FixedExchangeRates = Partial<Record<CurrencyCode, Partial<Record<CurrencyCode, number>>>>;

/**
 * @description
 * An {@link ExchangeRateProvider} with rates that are set in the config. It does not derive the
 * inverse of a rate.
 *
 * @example
 * ```ts
 * // 1 EUR is 0.95 CHF
 * new FixedExchangeRateProvider({ EUR: { CHF: 0.95 } });
 * ```
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @since 4.0.0
 */
export class FixedExchangeRateProvider implements ExchangeRateProvider {
    constructor(private readonly rates: FixedExchangeRates) {}

    getRate(ctx: RequestContext, { from, to }: { from: CurrencyCode; to: CurrencyCode }): number | undefined {
        return this.rates[from]?.[to];
    }
}
