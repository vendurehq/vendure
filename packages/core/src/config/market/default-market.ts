import { ID } from '@vendure/common/lib/shared-types';

import { idsAreEqual } from '../../common/utils';
import { Market } from '../../entity/market/market.entity';

import { MarketResolutionInput } from './market-resolution-strategy';

/**
 * The Market of a request which names none: the SalesChannel's default Market, else the Store's
 * default Market, else the first of the Markets, among the Markets the request may be in.
 *
 * Not exported from the package: it is shared by DefaultMarketResolutionStrategy,
 * RequestContextService and SalesChannelService only.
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
