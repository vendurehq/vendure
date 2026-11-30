import { Adjustment, AdjustmentType, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';

import { roundMoney } from '../round-money';
import { applyTaxShare, convertTaxBasis, getTaxShare, grossPriceOf, netPriceOf } from '../tax-utils';

/**
 * @description
 * The pricing inputs of an order line. `OrderLine` has this shape, so an entity, a working
 * copy or a plain object can be passed.
 *
 * These functions hold the arithmetic that the `OrderLine`, `ShippingLine` and `Surcharge`
 * getters run on read in v3. In v4 the default pricing pipeline calls them once, and the
 * results are stored (RFC OSS-1571, 6.1 and 6.2).
 */
export interface OrderLinePricingInput {
    listPrice: number;
    listPriceIncludesTax: boolean;
    quantity: number;
    orderPlacedQuantity?: number;
    /**
     * v3 stored the distributed and other adjustments of a line for its placed quantity and divided
     * them on read (#5127). v4 stores every adjustment as a total for the current quantity, and a
     * cancellation moves the cancelled units' share to its `CancellationLine` (RFC OSS-1571, 6.4).
     * Set this to read v3 rows (the backfill).
     */
    v3PlacedQuantityBasis?: boolean;
    adjustments: Adjustment[];
    taxLines: TaxLine[];
    quotedLinePrice?: number | null;
    quotedQuantity?: number | null;
}

export interface ShippingLinePricingInput {
    listPrice: number;
    listPriceIncludesTax: boolean;
    adjustments: Adjustment[];
    taxLines: TaxLine[];
}

export interface SurchargePricingInput {
    listPrice: number;
    listPriceIncludesTax: boolean;
    taxLines: TaxLine[];
}

export type LineAdjustmentFilter = AdjustmentType.PROMOTION | 'all';

export interface OrderLinePriceValues {
    unitPrice: number;
    unitPriceWithTax: number;
    discountedUnitPrice: number;
    discountedUnitPriceWithTax: number;
    proratedUnitPrice: number;
    proratedUnitPriceWithTax: number;
    linePrice: number;
    linePriceWithTax: number;
    discountedLinePrice: number;
    discountedLinePriceWithTax: number;
    proratedLinePrice: number;
    proratedLinePriceWithTax: number;
}

export interface ShippingLinePriceValues {
    price: number;
    priceWithTax: number;
    discountedPrice: number;
    discountedPriceWithTax: number;
}

export interface SurchargePriceValues {
    price: number;
    priceWithTax: number;
}

export function taxRateOf(taxLines: readonly TaxLine[] | undefined): number {
    return summate((taxLines ?? []) as TaxLine[], 'taxRate');
}

// ---------------------------------------------------------------------------------------------
// OrderLine
// ---------------------------------------------------------------------------------------------

function getQuote(line: OrderLinePricingInput): { price: number; quantity: number } | undefined {
    const { quotedLinePrice, quotedQuantity } = line;
    return quotedLinePrice != null && quotedQuantity != null && quotedQuantity > 0
        ? { price: quotedLinePrice, quantity: quotedQuantity }
        : undefined;
}

export function isQuotedLine(line: OrderLinePricingInput): boolean {
    return getQuote(line) != null;
}

function scaleAmount(amount: number, quantity: number, basis: number): number {
    return quantity === basis ? amount : (amount * quantity) / basis;
}

/**
 * Converts an amount in the line's list price basis to net or gross.
 */
export function lineWithTaxBasis(line: OrderLinePricingInput, amount: number, withTax: boolean): number {
    if (!!line.listPriceIncludesTax === withTax) {
        return amount;
    }
    const taxShare = getTaxShare(line.taxLines);
    if (taxShare != null) {
        return withTax ? amount * (1 + taxShare) : amount * (1 - taxShare);
    }
    const taxRate = taxRateOf(line.taxLines);
    return withTax ? grossPriceOf(amount, taxRate) : netPriceOf(amount, taxRate);
}

/**
 * The quantity an adjustment's line-total amount is spread over: the current quantity. For v3 rows
 * (`v3PlacedQuantityBasis`), item promotions follow the current quantity, distributed and other
 * adjustments the larger of the placed and current one.
 */
export function quantityBasisFor(line: OrderLinePricingInput, adjustment: Adjustment): number {
    const basis = (() => {
        if (!line.v3PlacedQuantityBasis) {
            return line.quantity;
        }
        switch (adjustment.type) {
            case AdjustmentType.PROMOTION:
                return line.quantity;
            case AdjustmentType.DISTRIBUTED_ORDER_PROMOTION:
            case AdjustmentType.OTHER:
            default:
                return Math.max(line.orderPlacedQuantity ?? 0, line.quantity);
        }
    })();
    return basis === 0 ? 1 : basis;
}

/**
 * The v3 `OrderLine.getPrice()` arithmetic.
 */
export function orderLinePrice(
    line: OrderLinePricingInput,
    withTax: boolean,
    quantity: number,
    adjustments?: LineAdjustmentFilter,
): number {
    const quote = getQuote(line);
    const quoted = quote != null;
    const amount = quote ? scaleAmount(quote.price, quantity, quote.quantity) : line.listPrice;
    let adjustmentTotal = 0;
    if (adjustments && line.quantity > 0) {
        for (const adjustment of line.adjustments ?? []) {
            if (adjustments === 'all' || adjustments === adjustment.type) {
                const basis = quantityBasisFor(line, adjustment);
                adjustmentTotal += quoted
                    ? scaleAmount(adjustment.amount, quantity, basis)
                    : adjustment.amount / basis;
            }
        }
    }
    const total = quoted ? Math.max(0, amount + adjustmentTotal) : amount + adjustmentTotal;
    const roundingQuantity = quoted ? 1 : quantity;
    const listPriceBasis = !!line.listPriceIncludesTax;
    const taxShare = withTax === listPriceBasis ? undefined : getTaxShare(line.taxLines);
    if (taxShare == null) {
        return roundMoney(lineWithTaxBasis(line, total, withTax), roundingQuantity);
    }
    return applyTaxShare(roundMoney(total, roundingQuantity), taxShare, withTax);
}

export function orderLinePriceValues(line: OrderLinePricingInput): OrderLinePriceValues {
    const q = line.quantity;
    const P = AdjustmentType.PROMOTION;
    return {
        unitPrice: orderLinePrice(line, false, 1),
        unitPriceWithTax: orderLinePrice(line, true, 1),
        discountedUnitPrice: orderLinePrice(line, false, 1, P),
        discountedUnitPriceWithTax: orderLinePrice(line, true, 1, P),
        proratedUnitPrice: orderLinePrice(line, false, 1, 'all'),
        proratedUnitPriceWithTax: orderLinePrice(line, true, 1, 'all'),
        linePrice: orderLinePrice(line, false, q),
        linePriceWithTax: orderLinePrice(line, true, q),
        discountedLinePrice: orderLinePrice(line, false, q, P),
        discountedLinePriceWithTax: orderLinePrice(line, true, q, P),
        proratedLinePrice: orderLinePrice(line, false, q, 'all'),
        proratedLinePriceWithTax: orderLinePrice(line, true, q, 'all'),
    };
}

/**
 * The v3 `OrderLine.discounts` arithmetic: adjustments grouped by source.
 */
export function orderLineDiscounts(line: OrderLinePricingInput): Discount[] {
    const groupedDiscounts = new Map<string, Discount>();
    for (const adjustment of line.adjustments ?? []) {
        const discountGroup = groupedDiscounts.get(adjustment.adjustmentSource);
        const lineAdjustmentAmount =
            line.quantity === 0
                ? 0
                : (adjustment.amount / quantityBasisFor(line, adjustment)) * line.quantity;
        const amount = lineWithTaxBasis(line, lineAdjustmentAmount, false);
        const amountWithTax = lineWithTaxBasis(line, lineAdjustmentAmount, true);
        if (discountGroup) {
            discountGroup.amount += amount;
            discountGroup.amountWithTax += amountWithTax;
        } else {
            groupedDiscounts.set(adjustment.adjustmentSource, {
                ...(adjustment as Omit<Adjustment, '__typename'>),
                amount: roundMoney(amount),
                amountWithTax: roundMoney(amountWithTax),
            });
        }
    }
    return [...groupedDiscounts.values()];
}

export function orderLineTaxableTotal(line: OrderLinePricingInput): number {
    return orderLinePrice(line, !!line.listPriceIncludesTax, line.quantity, 'all');
}

export function orderLineUnitPriceForPromotion(line: OrderLinePricingInput, withTax: boolean): number {
    const quote = getQuote(line);
    if (quote) {
        return lineWithTaxBasis(line, quote.price / quote.quantity, withTax);
    }
    return orderLinePrice(line, withTax, 1);
}

export function orderLineUnitPriceChangeSinceAdded(
    line: OrderLinePricingInput & { initialListPrice: number },
    withTax: boolean,
): number {
    const { initialListPrice, listPriceIncludesTax } = line;
    const taxRate = taxRateOf(line.taxLines);
    const initialPrice = withTax
        ? listPriceIncludesTax
            ? initialListPrice
            : grossPriceOf(initialListPrice, taxRate)
        : listPriceIncludesTax
          ? netPriceOf(initialListPrice, taxRate)
          : initialListPrice;
    return roundMoney(lineWithTaxBasis(line, line.listPrice, withTax) - initialPrice);
}

// ---------------------------------------------------------------------------------------------
// ShippingLine
// ---------------------------------------------------------------------------------------------

function shippingFromListPriceBasis(line: ShippingLinePricingInput, value: number, withTax: boolean) {
    return convertTaxBasis(value, withTax, line.taxLines, taxRateOf(line.taxLines));
}

function shippingAdjustmentsTotal(line: ShippingLinePricingInput): number {
    return summate(line.adjustments ?? [], 'amount');
}

/**
 * The v3 `ShippingLine` getters. Note that `price` is not rounded when the list price includes
 * tax and no tax amounts are stored: v3 returns the unrounded net value.
 */
export function shippingLinePriceValues(line: ShippingLinePricingInput): ShippingLinePriceValues {
    const discounted = line.listPrice + shippingAdjustmentsTotal(line);
    return {
        price: line.listPriceIncludesTax
            ? shippingFromListPriceBasis(line, line.listPrice, false)
            : line.listPrice,
        priceWithTax: roundMoney(
            line.listPriceIncludesTax
                ? line.listPrice
                : shippingFromListPriceBasis(line, line.listPrice, true),
        ),
        discountedPrice: roundMoney(
            line.listPriceIncludesTax ? shippingFromListPriceBasis(line, discounted, false) : discounted,
        ),
        discountedPriceWithTax: roundMoney(
            line.listPriceIncludesTax ? discounted : shippingFromListPriceBasis(line, discounted, true),
        ),
    };
}

export function shippingLineDiscounts(line: ShippingLinePricingInput): Discount[] {
    return (
        line.adjustments?.map(adjustment => {
            const amount = roundMoney(
                line.listPriceIncludesTax
                    ? shippingFromListPriceBasis(line, adjustment.amount, false)
                    : adjustment.amount,
            );
            const amountWithTax = roundMoney(
                line.listPriceIncludesTax
                    ? adjustment.amount
                    : shippingFromListPriceBasis(line, adjustment.amount, true),
            );
            return {
                ...(adjustment as Omit<Adjustment, '__typename'>),
                amount,
                amountWithTax,
            };
        }) ?? []
    );
}

export function shippingLineTaxableTotal(line: ShippingLinePricingInput): number {
    return roundMoney(line.listPrice + shippingAdjustmentsTotal(line));
}

// ---------------------------------------------------------------------------------------------
// Surcharge
// ---------------------------------------------------------------------------------------------

export function surchargePriceValues(surcharge: SurchargePricingInput): SurchargePriceValues {
    const convert = (value: number, withTax: boolean) =>
        convertTaxBasis(value, withTax, surcharge.taxLines, taxRateOf(surcharge.taxLines));
    return {
        price: roundMoney(
            surcharge.listPriceIncludesTax ? convert(surcharge.listPrice, false) : surcharge.listPrice,
        ),
        priceWithTax: roundMoney(
            surcharge.listPriceIncludesTax ? surcharge.listPrice : convert(surcharge.listPrice, true),
        ),
    };
}

// ---------------------------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------------------------

export interface OrderTotalsInput {
    lines?: OrderLinePricingInput[];
    shippingLines?: ShippingLinePricingInput[];
    surcharges?: SurchargePricingInput[];
}

export interface RateBasedOrderTotals {
    subTotal: number;
    subTotalWithTax: number;
    shipping: number;
    shippingWithTax: number;
}

/**
 * The rate-based order totals of a working copy. Since v4 `subTotal` is the lines only
 * (RFC OSS-1571, 6.1).
 */
export function rateBasedOrderTotals(order: OrderTotalsInput): RateBasedOrderTotals {
    let subTotal = 0;
    let subTotalWithTax = 0;
    for (const line of order.lines ?? []) {
        subTotal += orderLinePrice(line, false, line.quantity, 'all');
        subTotalWithTax += orderLinePrice(line, true, line.quantity, 'all');
    }
    let shipping = 0;
    let shippingWithTax = 0;
    for (const shippingLine of order.shippingLines ?? []) {
        const values = shippingLinePriceValues(shippingLine);
        shipping += values.discountedPrice;
        shippingWithTax += values.discountedPriceWithTax;
    }
    return { subTotal, subTotalWithTax, shipping, shippingWithTax };
}

// ---------------------------------------------------------------------------------------------
// The working copy's rate-based view
// ---------------------------------------------------------------------------------------------

type ViewLine = OrderLinePricingInput & Partial<OrderLinePriceValues>;
type ViewShippingLine = ShippingLinePricingInput & Partial<ShippingLinePriceValues>;
type ViewSurcharge = SurchargePricingInput & Partial<SurchargePriceValues>;

/**
 * @description
 * Writes the rate-based prices of every part of a pricing working copy into its price fields, so
 * promotions, shipping eligibility checkers and calculators read current values, as the v3 getters
 * gave them (RFC OSS-1571, 6.2: "Core recomputes the totals on the working copy after each step").
 * The order totals are left to the caller.
 */
export function writeWorkingCopyView(order: {
    lines?: ViewLine[];
    shippingLines?: ViewShippingLine[];
    surcharges?: ViewSurcharge[];
}) {
    for (const line of order.lines ?? []) {
        Object.assign(line, orderLinePriceValues(line));
    }
    for (const shippingLine of order.shippingLines ?? []) {
        Object.assign(shippingLine, shippingLinePriceValues(shippingLine));
    }
    for (const surcharge of order.surcharges ?? []) {
        Object.assign(surcharge, surchargePriceValues(surcharge));
    }
}

/**
 * @description
 * Writes rate-based prices into the stored price fields of an in-memory Order that was built from
 * inputs, and was never priced: the line, shipping line and surcharge prices, and the order
 * totals. It's for mock and test orders, such as the email plugin's preview events, which v3
 * priced with getters. A real Order is priced by the `OrderPricingStrategy` (RFC OSS-1571, 9b,
 * "other packages"). Tax line amounts are left as they are.
 *
 * @since 4.0.0
 */
export function applyRateBasedPrices<
    T extends {
        lines?: ViewLine[];
        shippingLines?: ViewShippingLine[];
        surcharges?: ViewSurcharge[];
    },
>(order: T): T {
    writeWorkingCopyView(order);
    const totals = rateBasedOrderTotals(order);
    const surchargeTotal = (order.surcharges ?? []).reduce((total, s) => total + (s.price ?? 0), 0);
    const surchargeTotalWithTax = (order.surcharges ?? []).reduce(
        (total, s) => total + (s.priceWithTax ?? 0),
        0,
    );
    Object.assign(order, totals, {
        surchargeTotal,
        surchargeTotalWithTax,
        total: totals.subTotal + surchargeTotal + totals.shipping,
        totalWithTax: totals.subTotalWithTax + surchargeTotalWithTax + totals.shippingWithTax,
    });
    return order;
}
