import { ID } from '@vendure/common/lib/shared-types';
import { Request } from 'express';

import { ApiType } from '../../api/common/get-api-type';
import type { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { idsAreEqual } from '../../common/utils';
import { Market } from '../../entity/market/market.entity';
import type { Order } from '../../entity/order/order.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../entity/store/store.entity';

/**
 * @description
 * What a {@link MarketResolutionStrategy} picks the Market of a request from.
 *
 * @docsCategory markets
 * @docsPage MarketResolutionStrategy
 * @since 4.0.0
 */
export interface MarketResolutionInput {
    /**
     * @description
     * The request, for a strategy which picks the Market from a domain, a path or another header.
     */
    req: Request;
    /**
     * @description
     * Whether the request is to the Shop API or the Admin API.
     */
    apiType: ApiType;
    /**
     * @description
     * The code which the request names in the Market header (`apiOptions.marketCodeKey`) or
     * in the query parameter of the same name, if any.
     */
    marketCode?: string;
    /**
     * @description
     * The Store of the request.
     */
    store: Store;
    /**
     * @description
     * The SalesChannel of the request, if it has one.
     */
    salesChannel?: SalesChannel;
    /**
     * @description
     * The Markets the request may be in, with their zones and countries, ordered by id: every
     * Market of the Store, or the SalesChannel's allowed Markets if it limits them.
     */
    markets: Market[];
}

/**
 * @description
 * Picks the {@link Market} of each Shop API and Admin API request which has a Store. A Market
 * holds the currency, languages, and tax settings of a region. For example, a custom strategy can
 * select the Market from the request's domain (`shop.example.de` vs. `shop.example.fr`), URL path,
 * or GeoIP headers so a single Store serves multiple regional storefronts without requiring a
 * `vendure-market` header on every request.
 *
 * The default, {@link DefaultMarketResolutionStrategy}, reads the code in the Market header and
 * falls back to the SalesChannel's default Market, then the Store's. A custom strategy can pick
 * the Market from the domain, the shipping country or the locale instead.
 *
 * `resolveMarket()` must return one of the given `markets`, or `undefined` for the default
 * Market: the SalesChannel's default Market, else the Store's, else the first of `markets`.
 * Returning a Market from another Store, or a Market disallowed by the request's
 * SalesChannel, throws an error. Throw an error to reject an invalid request, such as a request
 * naming a Market the Store does not have.
 *
 * Vendure calls `resolveMarket()` on every request, so avoid database queries; `input.markets`
 * already provides the cached Markets for the Store.
 *
 * :::info
 *
 * This is configured via the `apiOptions.marketResolutionStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory markets
 * @docsPage MarketResolutionStrategy
 * @docsWeight 0
 * @since 4.0.0
 */
export interface MarketResolutionStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the Market of the request: one of `input.markets`, or `undefined` for the default
     * Market, as {@link DefaultMarketResolutionStrategy} picks it without a Market header. Throws
     * an error to reject the request.
     */
    resolveMarket(input: MarketResolutionInput): Market | undefined | Promise<Market | undefined>;

    /**
     * @description
     * Whether an Order in the Market may be shipped to the country, which is checked when its
     * shipping address is set. An address that is refused is not stored, and the request fails
     * with an error.
     *
     * Without this method, the country must be one of the Market's `countries`, and a Market
     * without countries accepts every country, as {@link DefaultMarketResolutionStrategy} does.
     * Implement it to relax the rule, for example for a Market which ships worldwide but is picked
     * by country.
     *
     * @since 4.0.0
     */
    acceptsShippingCountry?(
        ctx: RequestContext,
        market: Market,
        countryCode: string,
        order: Order,
    ): boolean | Promise<boolean>;
}

/**
 * Whether the Market sells into the country: it has no countries, or the country is one of them.
 *
 * @internal
 */
export function marketSellsInto(market: Market, countryCode: string): boolean {
    return !market.countries?.length || market.countries.some(country => country.code === countryCode);
}

/**
 * The Market of a request which names none: the SalesChannel's default Market, else the Store's
 * default Market, else the first of the Markets, among the Markets the request may be in.
 *
 * @internal
 */
export function getDefaultMarket({
    store,
    salesChannel,
    markets,
}: Pick<MarketResolutionInput, 'store' | 'salesChannel' | 'markets'>): Market | undefined {
    const byId = (id: ID | null | undefined) =>
        id != null ? markets.find(market => idsAreEqual(market.id, id)) : undefined;
    return byId(salesChannel?.defaultMarketId) ?? byId(store.defaultMarketId) ?? markets[0];
}
