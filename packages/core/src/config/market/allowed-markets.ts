import { idsAreEqual } from '../../common/utils';
import { Market } from '../../entity/market/market.entity';

/**
 * Whether a request or an Order through a SalesChannel with the given allowed Markets may be in the
 * Market. No allowed Markets means every Market of the Store.
 *
 * Not exported from the package: it is the one rule for the Market header, `setOrderMarket` and
 * `ActiveScope.availableMarkets`, so that they always agree.
 */
export function isAllowedMarket(allowedMarkets: Market[] | undefined, market: Market): boolean {
    return !allowedMarkets?.length || allowedMarkets.some(allowed => idsAreEqual(allowed.id, market.id));
}
