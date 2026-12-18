import { LanguageCode } from '@vendure/common/lib/generated-types';

import { FacetValueChecker } from '../../../service/helpers/facet-value-checker/facet-value-checker';
import { PromotionCondition } from '../promotion-condition';
import { getKitUnitsByGroup, KitLines } from '../utils/kit-lines';

let facetValueChecker: FacetValueChecker;
const kitLines = new KitLines();

export const hasFacetValues = new PromotionCondition({
    code: 'at_least_n_with_facets',
    description: [
        { languageCode: LanguageCode.en, value: 'Buy at least { minimum } products with the given facets' },
    ],
    args: {
        minimum: {
            type: 'int',
            defaultValue: 1,
            ui: { component: '', min: 1 },
        },
        facets: { type: 'ID', list: true, ui: { component: 'facet-value-form-input' } },
    },
    init(injector) {
        facetValueChecker = injector.get(FacetValueChecker);
        kitLines.init(injector);
    },
    // eslint-disable-next-line no-shadow,@typescript-eslint/no-shadow
    async check(ctx, order, args) {
        let matches = 0;
        if (args.minimum < 1) return false;
        const kitUnits = getKitUnitsByGroup(order.lines);
        const countedGroups = new Set<string>();
        for (const line of order.lines) {
            if (await facetValueChecker.hasFacetValues(line, args.facets, ctx)) {
                matches += line.quantity;
            }
            // A kit counts once for each of its units, not once for each of its lines
            const groupKey = String(line.groupId);
            if (line.groupId != null && !countedGroups.has(groupKey)) {
                countedGroups.add(groupKey);
                const kitVariantId = await kitLines.getKitVariantId(ctx, line);
                if (
                    kitVariantId != null &&
                    (await facetValueChecker.variantHasFacetValues(kitVariantId, args.facets, ctx))
                ) {
                    matches += kitUnits.get(groupKey) ?? 0;
                }
            }
        }
        return args.minimum <= matches;
    },
});
