import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import type { ExternalLinePrice } from '../../config/order/order-pricing-strategy';
import { InternalServerError } from '../error/errors';

import { isPromotionAdjustment } from './promotion-adjustments';

/**
 * The `linePrices` of the input by OrderLine ID, checked: one entry per line of the Order, a
 * non-negative integer price, and parts as {@link ExternalLinePrice} describes them.
 */
export function linePriceMap(
    linePrices: ExternalLinePrice[],
    orderLineIds: ID[],
): Map<string, ExternalLinePrice> {
    const lineIds = new Set(orderLineIds.map(String));
    const map = new Map<string, ExternalLinePrice>();
    for (const linePrice of linePrices) {
        const key = String(linePrice.orderLineId);
        if (!lineIds.has(key)) {
            throw new InternalServerError(
                `linePrices has an entry for ${key}, which is no OrderLine of the Order`,
            );
        }
        if (map.has(key)) {
            throw new InternalServerError(`linePrices has more than one entry for the OrderLine ${key}`);
        }
        if (!Number.isSafeInteger(linePrice.price) || linePrice.price < 0) {
            throw new InternalServerError('linePrices must have non-negative integer prices');
        }
        checkLineParts(linePrice);
        map.set(key, linePrice);
    }
    return map;
}

function checkLineParts(linePrice: ExternalLinePrice) {
    for (const adjustment of linePrice.adjustments ?? []) {
        if (isPromotionAdjustment(adjustment)) {
            throw new InternalServerError(
                `linePrices must not have an adjustment with a promotion's source (${adjustment.adjustmentSource})`,
            );
        }
        if (
            adjustment.type !== AdjustmentType.PROMOTION &&
            adjustment.type !== AdjustmentType.DISTRIBUTED_ORDER_PROMOTION
        ) {
            throw new InternalServerError(
                `linePrices must have adjustments of type PROMOTION or DISTRIBUTED_ORDER_PROMOTION, not ${String(adjustment.type)}`,
            );
        }
        if (!Number.isSafeInteger(adjustment.amount) || adjustment.amount > 0) {
            throw new InternalServerError('linePrices must have zero or negative integer adjustments');
        }
    }
    const sources = new Set<string>();
    for (const charge of linePrice.charges ?? []) {
        if (!Number.isSafeInteger(charge.amount) || charge.amount <= 0) {
            throw new InternalServerError('linePrices must have positive integer charges');
        }
        if ((charge.taxLines ?? []).some(t => !Number.isFinite(t.taxRate) || t.taxRate < 0)) {
            throw new InternalServerError(
                `linePrices must have finite, non-negative tax rates for the charge ${charge.adjustmentSource}`,
            );
        }
        if (sources.has(charge.adjustmentSource)) {
            throw new InternalServerError(
                `linePrices has the charge ${charge.adjustmentSource} more than once for a line`,
            );
        }
        sources.add(charge.adjustmentSource);
    }
}
