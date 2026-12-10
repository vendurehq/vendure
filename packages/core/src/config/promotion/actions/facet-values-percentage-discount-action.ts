import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { FacetValueChecker } from '../../../service/helpers/facet-value-checker/facet-value-checker';
import { PromotionItemAction } from '../promotion-action';
import { KitLines } from '../utils/kit-lines';

let facetValueChecker: FacetValueChecker;
const kitLines = new KitLines();

export const discountOnItemWithFacets = new PromotionItemAction({
    code: 'facet_based_discount',
    args: {
        discount: {
            type: 'float',
            ui: {
                component: 'number-form-input',
                suffix: '%',
            },
        },
        facets: {
            type: 'ID',
            list: true,
            ui: { component: 'facet-value-form-input' },
        },
    },
    init(injector) {
        facetValueChecker = injector.get(FacetValueChecker);
        kitLines.init(injector);
    },
    async execute(ctx, orderLine, args) {
        if (await lineHasFacetValues(ctx, orderLine, args.facets)) {
            const unitPrice = orderLine.getUnitPriceForPromotion(ctx.requireMarket().pricesIncludeTax);
            return -unitPrice * (args.discount / 100);
        }
        return 0;
    },
    description: [
        { languageCode: LanguageCode.en, value: 'Discount products with these facets by { discount }%' },
    ],
});

/**
 * A line of a kit matches by its own variant or by the variant of its kit.
 */
async function lineHasFacetValues(ctx: RequestContext, line: OrderLine, facets: ID[]): Promise<boolean> {
    if (await facetValueChecker.hasFacetValues(line, facets, ctx)) {
        return true;
    }
    const kitVariantId = await kitLines.getKitVariantId(ctx, line);
    return kitVariantId != null && facetValueChecker.variantHasFacetValues(kitVariantId, facets, ctx);
}
