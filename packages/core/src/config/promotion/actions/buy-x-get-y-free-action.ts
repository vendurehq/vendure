import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { idsAreEqual } from '../../../common/utils';
import { buyXGetYFreeCondition } from '../conditions/buy-x-get-y-free-condition';
import { PromotionItemAction } from '../promotion-action';

export const buyXGetYFreeAction = new PromotionItemAction({
    code: 'buy_x_get_y_free',
    description: [
        {
            languageCode: LanguageCode.en,
            value: 'Buy X products, get Y products free',
        },
    ],
    args: {},
    conditions: [buyXGetYFreeCondition],
    execute(ctx, orderLine, args, state) {
        const freeItemsPerLine = state.buy_x_get_y_free.freeItemsPerLine;
        const freeQuantity = freeItemsPerLine[orderLine.id];
        if (freeQuantity) {
            // TODO(v4-channels P3-2): pricesIncludeTax moves to the order's Market with every other order-path read.
            const unitPrice = orderLine.getUnitPriceForPromotion(ctx.channel.pricesIncludeTax);
            return -unitPrice * (freeQuantity / orderLine.quantity);
        }
        return 0;
    },
});
