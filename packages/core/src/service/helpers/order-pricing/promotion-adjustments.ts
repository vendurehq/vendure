import { AdjustmentType } from '@vendure/common/lib/generated-types';

import { AdjustmentSource } from '../../../common/types/adjustment-source';

/**
 * @description
 * Whether an adjustment comes from one of Vendure's promotions, which the promotions step owns.
 * Any other adjustment on a line is one that a price strategy returned, such as an ERP's discount.
 *
 * @internal
 */
export function isPromotionAdjustment(adjustment: { adjustmentSource: string }): boolean {
    return AdjustmentSource.decodeSourceId(adjustment.adjustmentSource).type === AdjustmentType.PROMOTION;
}
