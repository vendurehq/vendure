import { filterAsync } from '@vendure/common/lib/filter-async';
import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { roundMoney } from '../../../common/round-money';
import { grossPriceOf, netPriceOf } from '../../../common/tax-utils';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { ShippingCalculationResult } from '../../../config/shipping-method/shipping-calculator';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { ShippingMethodService } from '../../services/shipping-method.service';
import { prorate } from '../order-calculator/prorate';
import {
    findShippingOption,
    setShippingLineOption,
    ShippingCalculator,
} from '../shipping-calculator/shipping-calculator';

/**
 * The services that the promotion and shipping steps of order pricing use. `recalculateTotals`
 * recalculates the order totals; the steps call it between adjustments, so each promotion sees
 * the totals that the earlier adjustments left.
 */
export interface OrderPricingStepDeps {
    configService: ConfigService;
    shippingMethodService: ShippingMethodService;
    shippingCalculator: ShippingCalculator;
    recalculateTotals: (order: Order) => void;
    /**
     * Called with each order-level discount once it is shared over the lines: the sum of the
     * shares, each in the price basis of its line. When every line is priced in the Channel's
     * basis, that is the amount the promotion returned. The snapshot checks the shares against it.
     */
    onOrderLevelDiscount?: (adjustmentSource: string, amount: number) => void;
    /**
     * Convert every promotion amount to the line's price basis and round it once. Without it, only
     * quoted lines are converted (`OrderLine.getAdjustmentAmount`). Set by the v4 default pricing
     * strategy (#5947).
     */
    convertEveryPromotionAmount?: boolean;
}

/**
 * @description
 * A promotion amount in the Channel's tax basis, converted to the line's tax basis and rounded
 * once on the line total. Unlike `OrderLine.getAdjustmentAmount`, this applies to every line,
 * not only to quoted ones (#5947).
 */
export function promotionAmountInLineBasis(line: OrderLine, amount: number, includesTax: boolean): number {
    if (includesTax === line.listPriceIncludesTax) {
        return roundMoney(amount);
    }
    // Promotions run while absolute tax amounts are detached, so the conversion uses the rate.
    return roundMoney(includesTax ? netPriceOf(amount, line.taxRate) : grossPriceOf(amount, line.taxRate));
}

function adjustmentAmount(
    deps: OrderPricingStepDeps,
    line: OrderLine,
    amount: number,
    includesTax: boolean,
): number {
    return deps.convertEveryPromotionAmount
        ? promotionAmountInLineBasis(line, amount, includesTax)
        : line.getAdjustmentAmount(amount, includesTax);
}

export async function applyPromotions(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    promotions: Promotion[],
): Promise<void> {
    await applyOrderItemPromotions(deps, ctx, order, promotions);
    await applyOrderPromotions(deps, ctx, order, promotions);
    return;
}

/**
 * @description
 * Applies promotions to OrderItems. This is a quite complex function, due to the inherent complexity
 * of applying the promotions, and also due to added complexity in the name of performance
 * optimization. Therefore, it is heavily annotated so that the purpose of each step is clear.
 * Additionally, this is used in both promotionItemAction and promotionLineAction,
 * as it is difficult to separate action types at this stage.
 */
export async function applyOrderItemPromotions(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    promotions: Promotion[],
): Promise<void> {
    // Clear every line before testing any promotion. Otherwise the discounts from the previous
    // calculation still reduce the subTotal which conditions such as minimum_order_amount test.
    for (const line of order.lines) {
        line.clearAdjustments();
    }
    deps.recalculateTotals(order);

    for (const line of order.lines) {
        for (const promotion of promotions) {
            // We need to test the promotion *again*, even though we've tested them for the line.
            // This is because the previous Promotions may have adjusted the Order in such a way
            // as to render later promotions no longer applicable.
            const applicableOrState = await promotion.test(ctx, order);
            if (applicableOrState) {
                const state = typeof applicableOrState === 'object' ? applicableOrState : undefined;
                const adjustment = await promotion.apply(ctx, { orderLine: line }, state);
                if (adjustment) {
                    line.addAdjustment({
                        ...adjustment,
                        amount: adjustmentAmount(deps, line, adjustment.amount, ctx.channel.pricesIncludeTax),
                    });
                    deps.recalculateTotals(order);
                }
                addPromotion(order, promotion);
            }
        }
        deps.recalculateTotals(order);
    }
    return;
}

export async function applyOrderPromotions(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    promotions: Promotion[],
): Promise<void> {
    const orderHasDistributedPromotions = !!order.discounts.find(
        adjustment => adjustment.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
    );
    if (orderHasDistributedPromotions) {
        // If the Order currently has any Order-level discounts applied, we need to
        // mark all OrderItems in the Order as "updated", since one or more of those
        // Order-level discounts may become invalid, which will require _all_ OrderItems
        // to be saved.
        order.lines.forEach(line => {
            line.clearAdjustments(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION);
        });
    }

    deps.recalculateTotals(order);
    const applicableOrderPromotions = await filterAsync(promotions, p => p.test(ctx, order).then(Boolean));
    if (applicableOrderPromotions.length) {
        for (const promotion of applicableOrderPromotions) {
            // re-test the promotion on each iteration, since the order total
            // may be modified by a previously-applied promotion
            const applicableOrState = await promotion.test(ctx, order);
            if (applicableOrState) {
                const state = typeof applicableOrState === 'object' ? applicableOrState : undefined;
                const adjustment = await promotion.apply(ctx, { order }, state);
                if (adjustment && adjustment.amount !== 0) {
                    const amount = adjustment.amount;
                    let sharedAmount = 0;
                    const { orderLineDiscountDistributionStrategy } = deps.configService.orderOptions;
                    const weights = await Promise.all(
                        order.lines.map(line =>
                            orderLineDiscountDistributionStrategy.getWeight(ctx, line, order),
                        ),
                    );
                    const distribution = prorate(weights, amount);
                    order.lines.forEach((line, i) => {
                        const shareOfAmount = adjustmentAmount(
                            deps,
                            line,
                            distribution[i],
                            ctx.channel.pricesIncludeTax,
                        );
                        const itemWeights = Array.from({
                            length: line.quantity,
                        }).map(() => line.unitPrice);
                        const itemDistribution = prorate(itemWeights, shareOfAmount);
                        sharedAmount += shareOfAmount;
                        line.addAdjustment({
                            amount: shareOfAmount,
                            adjustmentSource: adjustment.adjustmentSource,
                            description: adjustment.description,
                            type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
                            data: { itemDistribution },
                        });
                    });
                    deps.onOrderLevelDiscount?.(adjustment.adjustmentSource, sharedAmount);
                    deps.recalculateTotals(order);
                }
                addPromotion(order, promotion);
            }
        }
        deps.recalculateTotals(order);
    }
    return;
}

export async function applyShippingPromotions(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    promotions: Promotion[],
) {
    // A shipping line with no ShippingMethod has a fixed price: its stored adjustments are kept,
    // and no promotion applies to it.
    const pricedShippingLines = order.shippingLines.filter(line => line.shippingMethodId != null);
    const applicableOrderPromotions = await filterAsync(promotions, p => p.test(ctx, order).then(Boolean));
    if (applicableOrderPromotions.length) {
        pricedShippingLines.forEach(line => line.clearAdjustments());
        for (const promotion of applicableOrderPromotions) {
            // re-test the promotion on each iteration, since the order total
            // may be modified by a previously-applied promotion
            const applicableOrState = await promotion.test(ctx, order);
            if (applicableOrState) {
                const state = typeof applicableOrState === 'object' ? applicableOrState : undefined;
                for (const shippingLine of pricedShippingLines) {
                    const adjustment = await promotion.apply(ctx, { shippingLine, order }, state);
                    if (adjustment && adjustment.amount !== 0) {
                        shippingLine.addAdjustment(adjustment);
                    }
                }
                addPromotion(order, promotion);
            }
        }
    } else {
        // If there is no applicable promotion for shipping,
        // we should remove already assigned adjustment from shipping lines.
        for (const shippingLine of pricedShippingLines) {
            shippingLine.clearAdjustments();
        }
    }
}

export async function applyShipping(deps: OrderPricingStepDeps, ctx: RequestContext, order: Order) {
    // First we need to remove any ShippingLines which are no longer applicable
    // to the Order, i.e. there is no OrderLine which is assigned to the ShippingLine's
    // ShippingMethod.
    // A shipping line with no ShippingMethod (an imported order's shipping) is fixed: it keeps
    // its stored price, and no order line needs to reference it.
    const orderLineShippingLineIds = order.lines.map(line => line.shippingLineId);
    order.shippingLines = order.shippingLines.filter(
        shippingLine =>
            shippingLine.shippingMethodId == null || orderLineShippingLineIds.includes(shippingLine.id),
    );
    for (const shippingLine of order.shippingLines) {
        if (shippingLine.shippingMethodId == null) {
            continue;
        }
        const priced = await priceShippingLine(deps, ctx, order, shippingLine, shippingLine.shippingMethodId);
        if (!priced) {
            order.shippingLines = order.shippingLines.filter(sl => sl !== shippingLine);
        }
    }
}

/**
 * Prices a ShippingLine with its chosen option, or else with the cheapest option of any eligible
 * ShippingMethod. Returns false when no ShippingMethod can price it.
 */
async function priceShippingLine(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    shippingLine: ShippingLine,
    shippingMethodId: ID,
): Promise<boolean> {
    const currentShippingMethod = await deps.shippingMethodService.findOne(ctx, shippingMethodId);
    if (!currentShippingMethod) {
        return false;
    }
    const currentMethodStillEligible = await currentShippingMethod.test(ctx, order);
    let currentMethodQuotes: ShippingCalculationResult[] = [];
    if (currentMethodStillEligible) {
        currentMethodQuotes = await currentShippingMethod.applyQuotes(ctx, order);
        // With no stored code this is the cheapest option, whose code is then stored
        const chosenOption = findShippingOption(currentMethodQuotes, shippingLine.shippingOptionCode);
        if (chosenOption) {
            setShippingLineOption(shippingLine, currentShippingMethod, chosenOption);
            return true;
        }
        // The chosen ShippingOption is no longer offered, or the calculator returned nothing,
        // which also leaves the ShippingMethod out of eligibleShippingMethods. Fall back to
        // the cheapest option of any eligible ShippingMethod, this one included.
    }
    const otherMethods = await deps.shippingCalculator.getEligibleShippingMethods(ctx, order, [
        currentShippingMethod.id,
    ]);
    const candidates = currentMethodQuotes.length
        ? [{ method: currentShippingMethod, result: currentMethodQuotes[0] }, ...otherMethods]
        : otherMethods;
    candidates.sort((a, b) => a.result.price - b.result.price);
    const cheapest = candidates[0];
    if (!cheapest) {
        return false;
    }
    setShippingLineOption(shippingLine, cheapest.method, cheapest.result);
    return true;
}

/**
 * @description
 * Scales down the Promotion Adjustments of each ShippingLine whose discount exceeds its price,
 * so that the discount is at most the price. For use when the Promotions are frozen but the
 * shipping price was recalculated: an Adjustment stored against a higher price would otherwise
 * make shipping negative. Does not recalculate the Order's totals.
 */
export function capShippingDiscounts(order: Order) {
    for (const shippingLine of order.shippingLines ?? []) {
        const promotionAdjustments = (shippingLine.adjustments ?? []).filter(
            a => a.type === AdjustmentType.PROMOTION,
        );
        const discount = -promotionAdjustments.reduce((total, a) => total + a.amount, 0);
        const maxDiscount = Math.max(shippingLine.listPrice, 0);
        if (discount <= maxDiscount) {
            continue;
        }
        const factor = maxDiscount / discount;
        let remaining = maxDiscount;
        shippingLine.adjustments = shippingLine.adjustments.map(adjustment => {
            if (adjustment.type !== AdjustmentType.PROMOTION) {
                return adjustment;
            }
            const isLast = adjustment === promotionAdjustments[promotionAdjustments.length - 1];
            // The last one takes the rounding remainder, so the discount equals the price exactly
            const amount = isLast ? remaining : Math.round(-adjustment.amount * factor);
            remaining -= amount;
            return { ...adjustment, amount: -amount };
        });
    }
}

export function addPromotion(order: Order, promotion: Promotion) {
    if (order.promotions && !order.promotions.find(p => idsAreEqual(p.id, promotion.id))) {
        order.promotions.push(promotion);
    }
}

/**
 * Promotions are added to the Order as soon as their conditions pass, since a Promotion which
 * discounts nothing on one OrderLine may still discount a later line, the Order total or the
 * shipping. Once everything has been applied, any Promotion which ended up adjusting nothing
 * at all is removed again: `Order.promotions` is what the usage limits are counted from, so a
 * Promotion the customer got no benefit from must not consume a usage.
 *
 * Promotions whose actions define side effects are kept regardless, as their benefit (a free
 * gift, say) is not expressed as an adjustment amount - and on the first pass the side effect
 * has not run yet, so there is nothing to discount.
 */
export function removeIneffectivePromotions(order: Order) {
    if (!order.promotions?.length) {
        return;
    }
    const adjustmentSources = new Set<string>();
    for (const line of order.lines) {
        for (const adjustment of line.adjustments ?? []) {
            adjustmentSources.add(adjustment.adjustmentSource);
        }
    }
    for (const shippingLine of order.shippingLines ?? []) {
        for (const adjustment of shippingLine.adjustments ?? []) {
            adjustmentSources.add(adjustment.adjustmentSource);
        }
    }
    order.promotions = order.promotions.filter(
        promotion => adjustmentSources.has(promotion.getSourceId()) || promotion.hasSideEffects,
    );
}
