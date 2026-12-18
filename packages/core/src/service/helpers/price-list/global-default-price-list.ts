import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

/**
 * @description
 * The code prefix of the global default lists, which other lists can't use.
 *
 * @internal
 */
export const GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX = 'default-';

/**
 * @description
 * The code of the global default list of a currency: the list that a plain `price` writes to in a
 * global context, and that a global import writes to. See {@link BasePriceService}.
 *
 * @internal
 */
export function globalDefaultPriceListCode(currencyCode: CurrencyCode): string {
    return `${GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX}${currencyCode.toLowerCase()}`;
}

/**
 * @description
 * The code that a Store's base list of a currency is created with. Another list of the Store can
 * hold it, and then the base list gets a numbered code.
 *
 * @internal
 */
export function storeBaseListCode(currencyCode: CurrencyCode): string {
    return `base-${currencyCode.toLowerCase()}`;
}

/**
 * @description
 * Whether the list is the global default list of its currency.
 *
 * @internal
 */
export function isGlobalDefaultPriceList(list: {
    ownerStoreId: ID | null;
    ownerSellerId: ID | null;
    isBase: boolean;
    code: string;
    currencyCode: CurrencyCode;
}): boolean {
    return (
        list.ownerStoreId == null &&
        list.ownerSellerId == null &&
        !list.isBase &&
        list.code === globalDefaultPriceListCode(list.currencyCode)
    );
}
