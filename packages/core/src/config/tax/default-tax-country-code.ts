import { idsAreEqual } from '../../common/utils';
import { Market, Order, Zone } from '../../entity';

/**
 * @description
 * The default rule for the country whose country {@link TaxRate}s apply. It is used when the
 * configured {@link TaxZoneStrategy} does not implement `determineTaxCountryCode()`, and a strategy
 * that does can call it to keep the default for some cases.
 *
 * It returns the country of the Order's shipping address. With no Order or no shipping country, it
 * returns the Market's `taxCountryCode` when `activeTaxZone` is the Market's default tax Zone, so
 * that product pages and carts before an address is set show the rate of the seller's own country.
 * Otherwise it returns `undefined`, and only the zone rate of `activeTaxZone` applies.
 *
 * @example
 * ```ts
 * determineTaxCountryCode(ctx: RequestContext, market: Market, activeTaxZone: Zone, order?: Order) {
 *     if (isBusinessCustomer(order)) {
 *         return undefined;
 *     }
 *     return defaultTaxCountryCode(market, activeTaxZone, order);
 * }
 * ```
 *
 * @docsCategory tax
 * @since 4.0.0
 */
export function defaultTaxCountryCode(
    market: Pick<Market, 'defaultTaxZone' | 'taxCountryCode'>,
    activeTaxZone: Zone,
    order?: Order,
): string | undefined {
    const shippingCountryCode = order?.shippingAddress?.countryCode;
    if (shippingCountryCode) {
        return shippingCountryCode;
    }
    const isDefaultTaxZone = market.defaultTaxZone && idsAreEqual(activeTaxZone.id, market.defaultTaxZone.id);
    return (isDefaultTaxZone && market.taxCountryCode) || undefined;
}
