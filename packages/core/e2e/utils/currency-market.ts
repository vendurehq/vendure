import { DEFAULT_CHANNEL_CODE, DEFAULT_MARKET_CODE_KEY } from '@vendure/common/lib/shared-constants';

/**
 * The code of the default Store. The default Store's default Market and SalesChannel have the same
 * code, and the Markets it gets for other currencies are named after it.
 */
export const DEFAULT_STORE_CODE = DEFAULT_CHANNEL_CODE;

/**
 * The code of the Market which the default Store gets for a currency other than its default
 * currency: the Store code followed by the currency code in lower case.
 */
export function currencyMarketCode(currencyCode: string, storeCode: string = DEFAULT_STORE_CODE) {
    return `${storeCode}-${currencyCode.toLowerCase()}`;
}

/**
 * The query parameters which choose, for one request, the Market which a Store has for a currency
 * other than its default currency. See {@link currencyMarketCode}.
 */
export function inCurrencyMarket(currencyCode: string, storeCode: string = DEFAULT_STORE_CODE) {
    return { [DEFAULT_MARKET_CODE_KEY]: currencyMarketCode(currencyCode, storeCode) };
}
