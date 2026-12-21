import { filterAsync } from '@vendure/common/lib/filter-async';
import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { prorate } from '../../../common/order-pricing/largest-remainder';
import {
    hasCancelledUnits,
    lineWithTaxBasis,
    orderLinePrice,
    pricingInputOf,
} from '../../../common/order-pricing/price-arithmetic';
import { isPromotionAdjustment } from '../../../common/order-pricing/promotion-adjustments';
import { roundMoney } from '../../../common/round-money';
import { grossPriceOf, netPriceOf } from '../../../common/tax-utils';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { ShippingCalculationResult } from '../../../config/shipping-method/shipping-calculator';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { Promotion, PromotionState } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { ShippingMethodService } from '../../services/shipping-method.service';
import {
    findShippingOption,
    setShippingLineOption,
    ShippingCalculator,
} from '../shipping-calculator/shipping-calculator';

/**
 * The services that the promotion and shipping steps of order pricing use. `recalculateTotals`
 * recalculates the order totals; the steps call it between adjustments, so each promotion sees
 * the totals that the earlier adjustments left. With `changedLine`, nothing but that line changed
 * since the last call, and only that line's tax lines and share of the totals are updated. The item
 * promotion loop passes it, so the promotion conditions and actions it runs between two calls must
 * not change the Order: a change to another part is seen only at the next full recalculation, at
 * the start of the order promotions.
 */
export interface OrderPricingStepDeps {
    configService: ConfigService;
    shippingMethodService: ShippingMethodService;
    shippingCalculator: ShippingCalculator;
    recalculateTotals: (order: Order, changedLine?: OrderLine) => void;
    /**
     * Called with each order-level discount once it is shared over the lines: the sum of the
     * shares placed, each in the price basis of its line. It is less than the amount the promotion
     * returned when the lines can't take the whole discount, or when a line with cancelled units
     * keeps part of its share with them. The snapshot checks the stored shares against it.
     */
    onOrderLevelDiscount?: (adjustmentSource: string, amount: number) => void;
    /**
     * Convert every promotion amount to the line's price basis and round it once. Without it, only
     * quoted lines are converted ({@link quotedLineAdjustmentAmount}). Set by the v4 default pricing
     * strategy (#5947).
     */
    convertEveryPromotionAmount?: boolean;
}

/**
 * @description
 * A promotion amount in the Store's tax basis, converted to the line's tax basis and rounded
 * once on the line total. Unlike {@link quotedLineAdjustmentAmount}, this applies to every line,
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
        : quotedLineAdjustmentAmount(line, amount, includesTax);
}

/**
 * Converts a promotion amount in the tax basis of the Store to the tax basis of the line's quote,
 * rounded once on the line total. A line without a quote keeps the amount as the action returned
 * it. {@link promotionAmountInLineBasis} converts every line.
 */
export function quotedLineAdjustmentAmount(line: OrderLine, amount: number, includesTax: boolean): number {
    return line.isQuoted() ? promotionAmountInLineBasis(line, amount, includesTax) : amount;
}

/**
 * Adds an adjustment to a line. It limits the amount so that the adjustment never takes the line
 * below zero, and it drops an adjustment of zero.
 */
export function addLineAdjustment(line: OrderLine, adjustment: Adjustment): void {
    const maxDiscount =
        (line.listPriceIncludesTax ? line.proratedLinePriceWithTax : line.proratedLinePrice) * -1;
    const limitedAdjustment: Adjustment = {
        ...adjustment,
        amount: Math.max(maxDiscount, adjustment.amount),
    };
    if (limitedAdjustment.amount !== 0) {
        line.adjustments = line.adjustments.concat(limitedAdjustment);
    }
}

/**
 * Applies the item and order promotions. It leaves the order totals current: the order promotions
 * recalculate them after their last change.
 */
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
    // Only the promotions' adjustments: the discounts a price strategy returned in step 1 stay,
    // and the promotions see the line after them.
    for (const line of order.lines) {
        line.adjustments = (line.adjustments ?? []).filter(a => !isPromotionAdjustment(a));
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
                    addLineAdjustment(line, {
                        ...adjustment,
                        amount: adjustmentAmount(
                            deps,
                            line,
                            adjustment.amount,
                            ctx.requireMarket().pricesIncludeTax,
                        ),
                    });
                    deps.recalculateTotals(order, line);
                }
                addPromotion(order, promotion);
            }
        }
    }
    return;
}

export async function applyOrderPromotions(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    promotions: Promotion[],
): Promise<void> {
    // The shares of the order-level promotions are tested again, so they are cleared. The shares
    // of a discount that a price strategy returned in step 1 stay.
    for (const line of order.lines) {
        line.adjustments = (line.adjustments ?? []).filter(
            a => a.type !== AdjustmentType.DISTRIBUTED_ORDER_PROMOTION || !isPromotionAdjustment(a),
        );
    }

    deps.recalculateTotals(order);
    const applicableOrderPromotions = await filterAsync(promotions, p => p.test(ctx, order).then(Boolean));
    if (!applicableOrderPromotions.length) {
        return;
    }
    for (const promotion of applicableOrderPromotions) {
        // re-test the promotion on each iteration, since the order total
        // may be modified by a previously-applied promotion
        const applicableOrState = await promotion.test(ctx, order);
        if (applicableOrState) {
            const state = typeof applicableOrState === 'object' ? applicableOrState : undefined;
            const adjustment = await promotion.apply(ctx, { order }, state);
            if (adjustment && adjustment.amount !== 0) {
                // A Seller's Promotion shares its discount over the Seller's lines only
                await distributeOrderDiscount(deps, ctx, promotion.viewOfOrder(order), adjustment);
                deps.recalculateTotals(order);
            }
            addPromotion(order, promotion);
        }
    }
}

/**
 * Splits an order-level discount over the order lines by the weights of the
 * OrderLineDiscountDistributionStrategy, and adds each share to its line. For a Seller's Promotion,
 * `order` is the view of the Seller's lines (see `Promotion.viewOfOrder()`), whose lines are the
 * Order's own.
 *
 * A line takes no more discount than its prorated price. What a line can't take goes to the
 * other lines by their weights, until the whole discount is placed or no line with a weight can
 * take more. On a line with fewer units than were placed, the part of its share that the weights
 * give its cancelled units stays with them, so a strategy that weights lines by their placed
 * quantity keeps the shares of the other lines stable. That part is the line's weight minus its
 * weight as if no units had been cancelled, and at most what the cancelled units could take at
 * the line's prorated price per unit (its list price when no units are left).
 *
 * A positive amount is split by the weights with no cap and stored as it is, so that the snapshot
 * check (I3) rejects it: adjustments are discounts, and positive amounts are line charges. The sum
 * of the shares placed is reported to `onOrderLevelDiscount`.
 */
export async function distributeOrderDiscount(
    deps: OrderPricingStepDeps,
    ctx: RequestContext,
    order: Order,
    adjustment: Adjustment,
): Promise<void> {
    const { orderLineDiscountDistributionStrategy } = deps.configService.orderOptions;
    const weights = await Promise.all(
        order.lines.map(async line => orderLineDiscountDistributionStrategy.getWeight(ctx, line, order)),
    );
    // The part of each weight that belongs to cancelled units: the weight minus the weight of the
    // same line as if no units had been cancelled. The line is changed for that call only, one line
    // at a time, so no other call sees it.
    const cancelledWeights: number[] = [];
    for (const [i, line] of order.lines.entries()) {
        cancelledWeights.push(0);
        if (!hasCancelledUnits(line) || !(0 < weights[i])) {
            continue;
        }
        const { orderPlacedQuantity } = line;
        line.orderPlacedQuantity = line.quantity;
        try {
            const weight = await orderLineDiscountDistributionStrategy.getWeight(ctx, line, order);
            // A weight that isn't a number counts as no cancelled part
            cancelledWeights[i] = Number.isFinite(weight)
                ? Math.min(weights[i], Math.max(0, weights[i] - weight))
                : 0;
        } finally {
            line.orderPlacedQuantity = orderPlacedQuantity;
        }
    }
    const shares = shareOrderDiscount(
        deps,
        order.lines,
        weights,
        cancelledWeights,
        adjustment.amount,
        ctx.requireMarket().pricesIncludeTax,
    );
    const storedShares = storableShares(order.lines, shares);
    let sharedAmount = 0;
    order.lines.forEach((line, i) => {
        sharedAmount += storedShares[i];
        addLineAdjustment(line, {
            amount: storedShares[i],
            adjustmentSource: adjustment.adjustmentSource,
            description: adjustment.description,
            type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            ...(adjustment.funder != null ? { funder: adjustment.funder } : {}),
        });
    });
    deps.onOrderLevelDiscount?.(adjustment.adjustmentSource, sharedAmount);
}

/**
 * The shares as their lines can store them. Each negative share becomes the most its line can
 * store, and the cents it can't store go to the next line that shares the discount, in the order of
 * the lines. What is left after the last line is offered again from the first, until a pass stores
 * nothing more. Cents that no line can store are left out, so the shares add up to the discount
 * placed.
 *
 * The result is the same for the same lines in the same order, but it isn't always the most that
 * the lines could store together: a line early in the order can take part of the carry and leave a
 * rest that no later line can store, where another order would place it all.
 *
 * This relies on the step of a line never falling as the amount rises (see `storableShare()`):
 * then a line never stores less than in the pass before, and a pass after the second stores
 * nothing more. The pass limit guards against a MoneyStrategy whose `round()` breaks that.
 */
function storableShares(lines: OrderLine[], shares: number[]): number[] {
    const result = [...shares];
    const sharing = lines.map((_, i) => i).filter(i => shares[i] < 0);
    const maxPasses = 2 + sharing.length;
    let passes = 0;
    let carry = 0;
    let carryBefore: number;
    do {
        if (maxPasses < ++passes) {
            throw new Error(
                `The order discount shares did not settle after ${maxPasses} passes. ` +
                    'Check that MoneyStrategy.round() never gives a smaller result for a larger value.',
            );
        }
        carryBefore = carry;
        for (const i of sharing) {
            const wanted = Math.max(result[i] + carry, lineRoom(lines[i]));
            const stored = storableShare(lines[i], wanted);
            carry = result[i] + carry - stored;
            result[i] = stored;
        }
    } while (carry < 0 && carry !== carryBefore);
    return result;
}

/**
 * A line's room for a discount: its prorated price in its own price basis, as a negative amount.
 */
function lineRoom(line: OrderLine): number {
    return Math.min(0, -(line.listPriceIncludesTax ? line.proratedLinePriceWithTax : line.proratedLinePrice));
}

/**
 * The part of `share` (a negative amount in the line's price basis) that the line can store. A
 * share is stored as the step it makes in the line's prorated price, which the MoneyStrategy
 * rounds: a strategy that rounds each unit, for example, makes that price a multiple of the
 * quantity. So the result is the most negative step `s` with `share <= s <= 0`.
 *
 * This assumes that the step never falls as the amount rises towards 0, which holds when
 * `MoneyStrategy.round()` never gives a smaller result for a larger value. Then a binary search
 * over the amounts from `share` to 0 finds the step in a few tries. With the default MoneyStrategy, the step of `share` is
 * `share`.
 */
function storableShare(line: OrderLine, share: number): number {
    const withTax = !!line.listPriceIncludesTax;
    const adjustments = line.adjustments ?? [];
    const before = orderLinePrice(pricingInputOf(line, adjustments), withTax, line.quantity, 'all');
    const step = (amount: number) =>
        orderLinePrice(
            pricingInputOf(line, [
                ...adjustments,
                {
                    adjustmentSource: '',
                    description: '',
                    type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
                    amount,
                },
            ]),
            withTax,
            line.quantity,
            'all',
        ) - before;
    let low = Math.round(share);
    const first = step(low);
    if (share <= first) {
        return first;
    }
    // The step of `low` is more than `share`, the step of 0 is 0: find the lowest amount whose
    // step is not more than `share`
    let high = 0;
    while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (share <= step(middle)) {
            high = middle;
        } else {
            low = middle;
        }
    }
    return step(high);
}

/**
 * Each line's share of an order-level discount, in the line's price basis. `amount` is in the
 * Store's basis. Each round splits what is left over the lines that can still take a discount;
 * a line whose share would exceed its prorated price takes only that price, and leaves the round.
 */
function shareOrderDiscount(
    deps: OrderPricingStepDeps,
    lines: OrderLine[],
    weights: number[],
    cancelledWeights: number[],
    amount: number,
    includesTax: boolean,
): number[] {
    if (0 <= amount) {
        // Not a discount: split as it is, so that the snapshot check rejects it (I3).
        return prorate(weights, amount).map((share, i) =>
            adjustmentAmount(deps, lines[i], share, includesTax),
        );
    }
    // A discount is negative, so each line's room is its prorated price as a negative amount.
    const room = lines.map(lineRoom);
    const placedInStoreBasis = lines.map(() => 0);
    const shares = lines.map(() => 0);
    // As in prorate(), lines that all weigh 0 share the discount equally. Otherwise a line that
    // weighs 0 takes none of it.
    const lineWeights = weights.every(weight => weight === 0) ? weights.map(() => 1) : weights;
    // A line with cancelled units takes part even without room, to hold its cancelled units' part.
    let open = lines
        .map((_, i) => i)
        .filter(i => 0 < lineWeights[i] && (room[i] < 0 || 0 < cancelledWeights[i]));
    let remaining = amount;
    // Each round either places the rest or fills at least one line, so it ends within lines.length rounds.
    while (remaining < 0 && open.length) {
        const split = prorate(
            open.map(i => lineWeights[i]),
            remaining,
        );
        const filled: number[] = [];
        open.forEach((i, k) => {
            const inStoreBasis = placedInStoreBasis[i] + split[k];
            const inLineBasis = adjustmentAmount(deps, lines[i], inStoreBasis, includesTax);
            if (inLineBasis <= room[i]) {
                // The line takes only its prorated price; the rest of its share goes to the others,
                // except the part that the weights give its cancelled units, up to what those units
                // could take at the line's price per unit. That part stays with them (OSS-1820 will
                // store it on the CancellationLine).
                shares[i] = room[i];
                const taken = amountInStoreBasis(deps, lines[i], room[i], includesTax);
                const cancelledPart = roundMoney((inStoreBasis * cancelledWeights[i]) / lineWeights[i]);
                // Only units that were placed and are gone count. An active order's lines have an
                // orderPlacedQuantity of 0, and a modification can add units.
                const { quantity } = lines[i];
                const cancelledUnits = Math.max(0, (lines[i].orderPlacedQuantity ?? 0) - quantity);
                // A line with no units left has no prorated price, so its list price is the limit
                const cancelledRoom =
                    0 < quantity
                        ? roundMoney((taken / quantity) * cancelledUnits)
                        : -roundMoney(
                              lineWithTaxBasis(lines[i], lines[i].listPrice, includesTax) * cancelledUnits,
                          );
                const kept = Math.max(inStoreBasis - taken, cancelledPart, cancelledRoom);
                placedInStoreBasis[i] = taken + kept;
                filled.push(i);
            } else {
                shares[i] = inLineBasis;
                placedInStoreBasis[i] = inStoreBasis;
            }
        });
        remaining = amount - placedInStoreBasis.reduce((total, share) => total + share, 0);
        if (!filled.length) {
            break;
        }
        open = open.filter(i => !filled.includes(i));
    }
    return shares;
}

/**
 * The inverse of `adjustmentAmount`: a share in the line's price basis, in the Store's basis.
 */
function amountInStoreBasis(
    deps: OrderPricingStepDeps,
    line: OrderLine,
    amount: number,
    includesTax: boolean,
): number {
    const converted = deps.convertEveryPromotionAmount || line.isQuoted();
    if (!converted || includesTax === line.listPriceIncludesTax) {
        return amount;
    }
    return roundMoney(includesTax ? grossPriceOf(amount, line.taxRate) : netPriceOf(amount, line.taxRate));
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
    // Without an applicable promotion, the adjustments assigned earlier are removed.
    pricedShippingLines.forEach(line => {
        line.adjustments = [];
    });
    // The totals and tax amounts follow each change, so that each promotion sees current values
    deps.recalculateTotals(order);
    for (const promotion of applicableOrderPromotions) {
        // re-test the promotion on each iteration, since the order total
        // may be modified by a previously-applied promotion
        const applicableOrState = await promotion.test(ctx, order);
        if (applicableOrState) {
            const state = typeof applicableOrState === 'object' ? applicableOrState : undefined;
            const discounted = await applyPromotionToShippingLines(
                ctx,
                order,
                promotion,
                pricedShippingLines,
                state,
            );
            addPromotion(order, promotion);
            if (discounted) {
                deps.recalculateTotals(order);
            }
        }
    }
}

async function applyPromotionToShippingLines(
    ctx: RequestContext,
    order: Order,
    promotion: Promotion,
    shippingLines: ShippingLine[],
    state: PromotionState | undefined,
): Promise<boolean> {
    let discounted = false;
    for (const shippingLine of shippingLines) {
        const adjustment = await promotion.apply(ctx, { shippingLine, order }, state);
        if (adjustment && adjustment.amount !== 0) {
            shippingLine.adjustments = shippingLine.adjustments.concat(adjustment);
            discounted = true;
        }
    }
    return discounted;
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
    const currentShippingMethod = await deps.shippingMethodService.findOne(
        ctx,
        shippingMethodId,
        false,
        [],
        true,
    );
    if (!currentShippingMethod) {
        return false;
    }
    const currentMethodStillEligible = await currentShippingMethod.test(ctx, order);
    let currentMethodQuotes: ShippingCalculationResult[] = [];
    if (currentMethodStillEligible) {
        currentMethodQuotes = await deps.shippingCalculator.getQuotes(ctx, order, currentShippingMethod);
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
        // The discounts add up to the price exactly, and none is scaled above itself or below 0.
        // A positive PROMOTION adjustment weighs nothing, so it is scaled to 0 with the rest.
        const scaled = prorate(
            promotionAdjustments.map(a => Math.max(0, -a.amount)),
            maxDiscount,
        );
        shippingLine.adjustments = shippingLine.adjustments.map(adjustment => {
            const i = promotionAdjustments.indexOf(adjustment);
            // `|| 0`, so that a discount scaled to nothing is 0 rather than -0
            return i === -1 ? adjustment : { ...adjustment, amount: -scaled[i] || 0 };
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
