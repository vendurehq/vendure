import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../api/common/request-context';
import { UserInputError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { Market } from '../../entity/market/market.entity';
import type { Order } from '../../entity/order/order.entity';

import {
    MarketResolutionInput,
    MarketResolutionStrategy,
    marketSellsInto,
} from './market-resolution-strategy';

/**
 * @description
 * The default {@link MarketResolutionStrategy}. It picks, in this order:
 *
 * 1. the Market whose code the request names in the Market header (`apiOptions.marketCodeKey`).
 *    A code which names no Market of the Store, or one the SalesChannel doesn't allow, is an
 *    error, not a fallback, so that a storefront never shows another Market's prices without
 *    knowing it;
 * 2. the SalesChannel's default Market;
 * 3. the Store's default Market, or the first Market if that one is not allowed.
 *
 * So a Store with a single Market always resolves to it.
 *
 * An Order may be shipped only to a country of its Market, or anywhere when the Market has no
 * countries.
 *
 * @docsCategory markets
 * @docsPage MarketResolutionStrategy
 * @since 4.0.0
 */
export class DefaultMarketResolutionStrategy implements MarketResolutionStrategy {
    resolveMarket({ marketCode, store, salesChannel, markets }: MarketResolutionInput): Market | undefined {
        if (marketCode) {
            const named = markets.find(market => market.code === marketCode);
            if (!named) {
                throw new UserInputError('error.market-code-not-found', {
                    marketCode,
                    storeCode: store.code,
                });
            }
            return named;
        }
        const byId = (id: ID | null | undefined) =>
            id != null ? markets.find(market => idsAreEqual(market.id, id)) : undefined;
        return byId(salesChannel?.defaultMarketId) ?? byId(store.defaultMarketId) ?? markets[0];
    }

    acceptsShippingCountry(ctx: RequestContext, market: Market, countryCode: string, order: Order): boolean {
        return marketSellsInto(market, countryCode);
    }
}
