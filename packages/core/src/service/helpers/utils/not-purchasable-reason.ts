import { NotPurchasableReason as ShopNotPurchasableReason } from '@vendure/common/lib/generated-shop-types';

import { RequestContext } from '../../../api/common/request-context';
import { NotPurchasableCause, PurchasableStatus } from '../../../common/error/errors';

/**
 * The reason to give in the API of the context. A shopper does not see why a variant is
 * unavailable: a variant that is not listed, one that is hidden from the buyer
 * (`NOT_VISIBLE_TO_BUYER`) and a variant with no price are all `UNAVAILABLE`. The Admin API gives
 * the cause as it is.
 *
 * @internal
 */
export function toApiNotPurchasableReason(
    ctx: RequestContext,
    reason: NotPurchasableCause,
): NotPurchasableCause | `${ShopNotPurchasableReason}` {
    if (ctx.apiType !== 'shop') {
        return reason;
    }
    switch (reason) {
        case 'PRICE_ON_REQUEST':
        case 'OUT_OF_STOCK':
            return reason;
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
