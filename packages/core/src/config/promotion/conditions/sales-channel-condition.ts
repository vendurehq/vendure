import { LanguageCode } from '@vendure/common/lib/generated-types';

import { idsAreEqual } from '../../../common/utils';
import { PromotionCondition } from '../promotion-condition';

/**
 * @description
 * Passes when the Order is placed through one of the given SalesChannels, such as a promotion
 * which only applies at the tills of a Store, or only in its app.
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
        },
    },
    check(ctx, order, args) {
        // TODO(v4-channels P3-2): read the Order's SalesChannel once the Order records it.
        const salesChannelId = ctx.salesChannel?.id;
        return salesChannelId != null && args.salesChannelIds.some(id => idsAreEqual(id, salesChannelId));
    },
});
