import { RequestContext } from '../../../api/common/request-context';
import { defaultTaxCountryCode } from '../../../config/tax/default-tax-country-code';
import { TaxOrigin, TaxZoneStrategy } from '../../../config/tax/tax-zone-strategy';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { Zone } from '../../../entity/zone/zone.entity';

/**
 * Returns the country code used to look up country TaxRates: the result of the strategy's
 * `determineTaxCountryCode()` when it implements it, otherwise of {@link defaultTaxCountryCode}.
 * An empty string counts as no country.
 *
 * This is internal so that a strategy cannot call it for the default and recurse into itself.
 * The result is not cached on the request, so a strategy with expensive work caches it itself.
 * The active tax Zone it receives is cached per Order, and cleared when the Order's addresses or
 * Customer change.
 */
export async function resolveTaxCountryCode(
    strategy: TaxZoneStrategy,
    ctx: RequestContext,
    market: Market,
    activeTaxZone: Zone,
    order?: Order,
    origin?: TaxOrigin,
): Promise<string | undefined> {
    const countryCode = strategy.determineTaxCountryCode
        ? await strategy.determineTaxCountryCode(ctx, market, activeTaxZone, order, origin)
        : defaultTaxCountryCode(market, activeTaxZone, order);
    return countryCode || undefined;
}
