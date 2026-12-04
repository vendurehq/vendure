import { DEFAULT_CHANNEL_CODE, DEFAULT_MARKET_CODE_KEY } from '@vendure/common/lib/shared-constants';

/**
 * The query parameters which choose, for one request, the Market which the store mirror writes for
 * a currency of the Channel other than its default currency. Its code is the Channel code followed
 * by the currency code in lower case.
 */
export function inCurrencyMarket(currencyCode: string, channelCode: string = DEFAULT_CHANNEL_CODE) {
    return { [DEFAULT_MARKET_CODE_KEY]: `${channelCode}-${currencyCode.toLowerCase()}` };
}
