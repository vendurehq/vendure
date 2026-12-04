import { NotPurchasableReason as ShopNotPurchasableReason } from '@vendure/common/lib/generated-shop-types';

import { RequestContext } from '../../../api/common/request-context';
import { NotPurchasableReason } from '../../../common/error/errors';

/**
 * The reason to give in the API of the context. A shopper does not see why a variant is
 * unavailable: a variant that is not listed and a variant with no price are both `UNAVAILABLE`,
 * and no price for the buyer is `PRICE_ON_REQUEST`. The Admin API gives the reason as it is.
 *
 * @internal
 */
export function toApiNotPurchasableReason(
    ctx: RequestContext,
    reason: NotPurchasableReason,
): NotPurchasableReason | `${ShopNotPurchasableReason}` {
    if (ctx.apiType !== 'shop') {
        return reason;
    }
    switch (reason) {
        case 'NO_BUYER_PRICE':
            return 'PRICE_ON_REQUEST';
        case 'OUT_OF_STOCK':
            return 'OUT_OF_STOCK';
        default:
            return 'UNAVAILABLE';
    }
}
