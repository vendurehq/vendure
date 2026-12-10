import { NotPurchasableReason as ShopNotPurchasableReason } from '@vendure/common/lib/generated-shop-types';

import { RequestContext } from '../../../api/common/request-context';
import { NotPurchasableReason, PurchasableStatus } from '../../../common/error/errors';

/**
 * The reason to give in the API of the context. A shopper does not see why a variant is
 * unavailable: a variant that is not listed, one that is hidden from the buyer
 * (`NOT_VISIBLE_TO_BUYER`) and a variant with no price are all `UNAVAILABLE`,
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

/**
 * The `PurchasableStatus` GraphQL type.
 *
 * @internal
 */
export interface ApiPurchasableStatus {
    isPurchasable: boolean;
    reason: string | null;
    detail?: string | null;
}

/**
 * The status to give in the API of the context, with its reason as `toApiNotPurchasableReason()`
 * gives it. Only the Admin API has the `detail`.
 *
 * @internal
 */
export function toApiPurchasableStatus(ctx: RequestContext, status: PurchasableStatus): ApiPurchasableStatus {
    const reason = status.reason ? toApiNotPurchasableReason(ctx, status.reason) : null;
    return ctx.apiType === 'shop'
        ? { isPurchasable: status.isPurchasable, reason }
        : { isPurchasable: status.isPurchasable, reason, detail: status.detail ?? null };
}
