import { LanguageCode } from '@vendure/common/lib/generated-types';

import { idsAreEqual } from '../../../common/utils';
import { PromotionCondition } from '../promotion-condition';

/**
 * @description
 * Passes when the Order is placed in one of the given Markets, such as a promotion which only
 * applies in Germany. It reads the Market which the Order records, so it does not change when the
 * Order is priced again in another context. An Order with no Market never passes.
 *
 * @docsCategory promotions
 * @docsPage PromotionCondition
 * @since 4.0.0
 */
export const marketCondition = new PromotionCondition({
    code: 'market',
    description: [{ languageCode: LanguageCode.en, value: 'Order is placed in a Market' }],
    args: {
        marketIds: {
            type: 'ID',
            list: true,
            label: [{ languageCode: LanguageCode.en, value: 'Markets' }],
            ui: { component: 'market-form-input' },
        },
    },
    check(ctx, order, args) {
        // The Order's own Market, not the request's: an Admin context which prices the Order
        // again, as for a modification or a draft, keeps its discounts
        const marketId = order.marketId;
        return marketId != null && args.marketIds.some(id => idsAreEqual(id, marketId));
    },
});
