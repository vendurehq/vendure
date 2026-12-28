import { LanguageCode } from '@vendure/common/lib/generated-types';

import { idsAreEqual } from '../../../common/utils';
import { PromotionCondition } from '../promotion-condition';

/**
 * @description
 * Passes when the Order is placed through one of the given SalesChannels, such as a promotion
 * which only applies at the tills of a Store, or only in its app. It reads the SalesChannel which
 * the Order records, so it does not change when the Order is priced again in another context. An
 * Order with no SalesChannel never passes.
 *
 * @docsCategory promotions
 * @docsPage PromotionCondition
 * @since 4.0.0
 */
export const salesChannelCondition = new PromotionCondition({
    code: 'sales_channel',
    description: [{ languageCode: LanguageCode.en, value: 'Order is placed through a SalesChannel' }],
    args: {
        salesChannelIds: {
            type: 'ID',
            list: true,
            label: [{ languageCode: LanguageCode.en, value: 'SalesChannels' }],
            ui: { component: 'sales-channel-form-input' },
        },
    },
    check(ctx, order, args) {
        // The Order's own SalesChannel, not the request's: an Admin context which prices the
        // Order again, as for a modification or a draft, keeps its discounts
        const salesChannelId = order.salesChannelId;
        return salesChannelId != null && args.salesChannelIds.some(id => idsAreEqual(id, salesChannelId));
    },
});
