import { DEFAULT_CHANNEL_CODE, DEFAULT_MARKET_CODE_KEY } from '@vendure/common/lib/shared-constants';

/**
 * The code of the Market which the store mirror writes for a currency of the Channel other than its
 * default currency: the Channel code followed by the currency code in lower case.
 */
export function currencyMarketCode(currencyCode: string, channelCode: string = DEFAULT_CHANNEL_CODE) {
    return `${channelCode}-${currencyCode.toLowerCase()}`;
}

/**
 * The query parameters which choose, for one request, the Market which the store mirror writes for
 * a currency of the Channel other than its default currency. See {@link currencyMarketCode}.
 */
export function inCurrencyMarket(currencyCode: string, channelCode: string = DEFAULT_CHANNEL_CODE) {
    return { [DEFAULT_MARKET_CODE_KEY]: currencyMarketCode(currencyCode, channelCode) };
}
