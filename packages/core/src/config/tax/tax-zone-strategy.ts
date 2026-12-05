import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Market, Order, Zone } from '../../entity';

/**
 * @description
 * Defines how the active {@link Zone} is determined for the purposes of calculating taxes.
 *
 * This strategy is used in 2 scenarios:
 *
 * 1. To determine the applicable Zone when calculating the taxRate to apply when displaying ProductVariants. In this case the
 * `order` argument will be undefined, as the request is not related to a specific Order.
 * 2. To determine the applicable Zone when calculating the taxRate on the contents of a specific Order. In this case the
 * `order` argument _will_ be defined, and can be used in the logic. For example, the shipping address can be taken into account.
 *
 * Note that this method is called very often in a typical user session, so any work it performs should be designed with as little
 * performance impact as possible.
 *
 * The strategy can also choose the country whose country {@link TaxRate}s apply, by implementing the
 * optional `determineTaxCountryCode()` method. By default this is the country of the shipping address,
 * see {@link defaultTaxCountryCode}.
 *
 * For the OrderLines of a {@link Seller}, both methods also receive the Seller's {@link TaxOrigin}:
 * the country its goods are taxed from in the Market. The built-in strategies ignore it, so a
 * Seller's lines are taxed as the shop's are. A marketplace whose sellers are taxed from their own
 * country can use it, for example to apply the rates of that country for some buyers.
 *
 * :::info
 *
 * This is configured via the `taxOptions.taxZoneStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory tax
 */
export interface TaxZoneStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the active tax Zone. The zone rate of this Zone applies when no country rate does.
     *
     * `market` is the Market the price is calculated in, with its `defaultTaxZone` loaded. Since
     * v4.0 it replaces the Channel argument: the tax settings belong to the Market.
     *
     * `origin` (since v4.0) is given for the OrderLines of a Seller, and for the price of a
     * Seller's offer: see {@link TaxOrigin}. Its result is not cached on the request then.
     */
    determineTaxZone(
        ctx: RequestContext,
        zones: Zone[],
        market: Market,
        order?: Order,
        origin?: TaxOrigin,
    ): Zone | Promise<Zone> | undefined;

    /**
     * @description
     * Returns the country code used to look up country {@link TaxRate}s. A country rate for this
     * country wins over the zone rate of `activeTaxZone`, which is the Zone that `determineTaxZone()`
     * returned for the same calculation. Return `undefined` to apply no country rate, so that only
     * the zone rate of `activeTaxZone` applies, then the 0% default.
     *
     * When this method is not implemented, {@link defaultTaxCountryCode} is used, which returns the
     * country of the shipping address. A strategy can call that function to keep the default for
     * some cases.
     *
     * As with `determineTaxZone()`, `order` is undefined when a price is calculated outside an
     * Order, for example on a product page or in the search index. The result is recorded on the
     * Order as `Order.taxCountryCode`, and when it changes, every OrderLine is taxed again.
     *
     * Like `determineTaxZone()`, this method is called very often, and its result is not cached.
     * A strategy that does expensive work should cache it itself.
     *
     * `origin` is given for the OrderLines of a Seller, as for `determineTaxZone()`. The result
     * for a Seller's lines is not recorded on the Order.
     *
     * @example
     * ```ts
     * // B2B reverse charge: no VAT for business customers, the default rules for everyone else.
     * export class ReverseChargeTaxZoneStrategy implements TaxZoneStrategy {
     *     determineTaxZone(ctx: RequestContext, zones: Zone[], market: Market, order?: Order) {
     *         if (isBusinessCustomer(order)) {
     *             return zones.find(zone => zone.name === 'Reverse charge');
     *         }
     *         return market.defaultTaxZone ?? undefined;
     *     }
     *
     *     determineTaxCountryCode(ctx: RequestContext, market: Market, activeTaxZone: Zone, order?: Order) {
     *         if (isBusinessCustomer(order)) {
     *             // No country rate, so the 0% zone rate of the 'Reverse charge' Zone applies
     *             return undefined;
     *         }
     *         return defaultTaxCountryCode(market, activeTaxZone, order);
     *     }
     * }
     * ```
     *
     * @since 4.0.0
     */
    determineTaxCountryCode?(
        ctx: RequestContext,
        market: Market,
        activeTaxZone: Zone,
        order?: Order,
        origin?: TaxOrigin,
    ): string | undefined | Promise<string | undefined>;
}

/**
 * @description
 * Where a {@link Seller}'s goods are taxed from, passed to the {@link TaxZoneStrategy} for the
 * Seller's OrderLines. `countryCode` is the Seller's tax origin in the Market: its
 * {@link SellerMarketTaxOrigin} there, otherwise the Seller's own `countryCode`. It is
 * `undefined` when the Seller has neither.
 *
 * @example
 * ```ts
 * // Sellers outside the EU sell without VAT
 * export class SellerOriginTaxZoneStrategy extends AddressBasedTaxZoneStrategy {
 *     determineTaxCountryCode(
 *         ctx: RequestContext,
 *         market: Market,
 *         activeTaxZone: Zone,
 *         order?: Order,
 *         origin?: TaxOrigin,
 *     ) {
 *         if (origin?.countryCode && !EU_COUNTRIES.includes(origin.countryCode)) {
 *             return undefined;
 *         }
 *         return defaultTaxCountryCode(market, activeTaxZone, order);
 *     }
 * }
 * ```
 *
 * @docsCategory tax
 * @docsPage TaxZoneStrategy
 * @since 4.0.0
 */
export interface TaxOrigin {
    sellerId: ID;
    countryCode: string | undefined;
}
