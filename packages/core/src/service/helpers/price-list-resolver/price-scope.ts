import type { RequestContext } from '../../../api/common/request-context';

import type { PriceListResolutionScope } from './price-list-resolver';

/**
 * @description
 * The scope of a price: the Store, Market and currency of the context. A context without a Store or
 * a Market has no prices.
 *
 * @internal
 */
// TODO(v4-channels P3-1): the currency is ctx.currencyCode until it comes from the Market.
export function priceScopeOf(ctx: RequestContext): PriceListResolutionScope | undefined {
    if (ctx.store?.id == null || ctx.market?.id == null) {
        return undefined;
    }
    return { storeId: ctx.store.id, marketId: ctx.market.id, currencyCode: ctx.currencyCode };
}
