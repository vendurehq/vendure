import { CurrencyCode } from '@vendure/common/lib/generated-types';

import type { RequestContext } from '../../../api/common/request-context';
import type { InjectableStrategy } from '../../../common/types/injectable-strategy';

/**
 * @description
 * Supplies exchange rates for {@link CurrencyConversionBuyerPriceLayer}. For example, an
 * international storefront can implement this interface to fetch and cache daily FX rates from a
 * central bank, an ERP, or a currency API, or use {@link FixedExchangeRateProvider} for static
 * rates. Vendure core includes no live rate provider.
 *
 * The layer calls `getRate()` for each price that it converts, so a provider that reads from a
 * remote service must cache the rates itself.
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @since 4.0.0
 */
export interface ExchangeRateProvider extends InjectableStrategy {
    /**
     * @description
     * Returns the amount of the `to` currency that one unit of the `from` currency is worth, or
     * `undefined` if there is no rate. Then the variant gets no converted price.
     */
    getRate(
        ctx: RequestContext,
        args: { from: CurrencyCode; to: CurrencyCode },
    ): number | undefined | Promise<number | undefined>;
}
