import { CurrencyCode } from '@vendure/common/lib/generated-types';

import type { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';

import type { ExchangeRateStrategy } from './exchange-rate-strategy';

/**
 * @description
 * The rates of a {@link FixedExchangeRateStrategy}, as `rates[from][to]`.
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @since 4.0.0
 */
export type FixedExchangeRates = Partial<Record<CurrencyCode, Partial<Record<CurrencyCode, number>>>>;

/**
 * @description
 * An {@link ExchangeRateStrategy} with rates that are set in the config. It does not derive the
 * inverse of a rate, and it throws for a rate that is not a positive number.
 *
 * @example
 * ```ts
 * // 1 EUR is 0.95 CHF
 * new FixedExchangeRateStrategy({ EUR: { CHF: 0.95 } });
 * ```
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @since 4.0.0
 */
export class FixedExchangeRateStrategy implements ExchangeRateStrategy {
    constructor(private readonly rates: FixedExchangeRates) {
        for (const [from, targets] of Object.entries(rates)) {
            for (const [to, rate] of Object.entries(targets)) {
                if (!Number.isFinite(rate) || rate <= 0) {
                    throw new InternalServerError(
                        `The exchange rate from ${from} to ${to} must be a positive number`,
                    );
                }
            }
        }
    }

    getRate(ctx: RequestContext, { from, to }: { from: CurrencyCode; to: CurrencyCode }): number | undefined {
        return this.rates[from]?.[to];
    }
}
