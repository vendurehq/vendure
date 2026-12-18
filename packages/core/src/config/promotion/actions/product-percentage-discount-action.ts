import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { idsAreEqual } from '../../../common/utils';
import { PromotionItemAction } from '../promotion-action';
import { KitLines } from '../utils/kit-lines';

const kitLines = new KitLines();

export const productsPercentageDiscount = new PromotionItemAction({
    code: 'products_percentage_discount',
    description: [{ languageCode: LanguageCode.en, value: 'Discount specified products by { discount }%' }],
    args: {
        discount: {
            type: 'float',
            ui: {
                component: 'number-form-input',
                suffix: '%',
                min: 0,
            },
        },
        productVariantIds: {
            type: 'ID',
            list: true,
            ui: { component: 'product-selector-form-input' },
            label: [{ languageCode: LanguageCode.en, value: 'Product variants' }],
        },
    },
    init(injector) {
        kitLines.init(injector);
    },
    async execute(ctx, orderLine, args) {
        // A line of a kit matches by its own variant or by the variant of its kit
        if (
            containsId(args.productVariantIds, orderLine.productVariant.id) ||
            containsId(args.productVariantIds, await kitLines.getKitVariantId(ctx, orderLine))
        ) {
            const unitPrice = orderLine.getUnitPriceForPromotion(ctx.requireMarket().pricesIncludeTax);
            return -unitPrice * (args.discount / 100);
        }
        return 0;
    },
});

function containsId(ids: ID[], variantId: ID | null): boolean {
    return variantId != null && !!ids.find(id => idsAreEqual(id, variantId));
}
