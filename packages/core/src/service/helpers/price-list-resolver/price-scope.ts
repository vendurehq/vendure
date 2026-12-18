import type { RequestContext } from '../../../api/common/request-context';

import type { PriceListResolutionScope } from './price-list-resolver';

/**
 * @description
 * The scope of a price: the Store and Market of the context, and the Market's currency. A context without a Store or
 * a Market has no prices.
 *
 * @internal
 */
export function priceScopeOf(ctx: RequestContext): PriceListResolutionScope | undefined {
    const { store, market } = ctx;
    if (store?.id == null || market?.id == null) {
        return undefined;
    }
    return { storeId: store.id, marketId: market.id, currencyCode: market.currencyCode };
}
