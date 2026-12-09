import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { idsAreEqual } from '../../../common/utils';
import { PromotionCondition } from '../promotion-condition';
import { getKitUnitsByGroup, KitLines } from '../utils/kit-lines';

const kitLines = new KitLines();

export const containsProducts = new PromotionCondition({
    code: 'contains_products',
    description: [
        { languageCode: LanguageCode.en, value: 'Buy at least { minimum } of the specified products' },
    ],
    args: {
        minimum: {
            type: 'int',
            defaultValue: 1,
            ui: { component: '', min: 1 },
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
    async check(ctx, order, args) {
        const ids = args.productVariantIds;
        if (args.minimum < 1) return false;
        let matches = 0;
        const kitUnits = getKitUnitsByGroup(order.lines);
        const countedGroups = new Set<string>();
        for (const line of order.lines) {
            if (containsId(ids, line.productVariant.id)) {
                matches += line.quantity;
            }
            // A kit counts once for each of its units, not once for each of its lines
            const groupKey = String(line.groupId);
            if (line.groupId != null && !countedGroups.has(groupKey)) {
                countedGroups.add(groupKey);
                const kitVariantId = await kitLines.getKitVariantId(ctx, line);
                if (kitVariantId != null && containsId(ids, kitVariantId)) {
                    matches += kitUnits.get(groupKey) ?? 0;
                }
            }
        }
        return args.minimum <= matches;
    },
});

function containsId(ids: ID[], variantId: ID): boolean {
    return !!ids.find(id => idsAreEqual(id, variantId));
}
