// Ported from @vendure/core 4.0 at 97512857e: packages/core/src/common/order-pricing/price-
// arithmetic.ts. Only the imports changed, and the docs tags are removed. Keep it in step with the
// v4 file, so the pre-backfill writes the values the v4 migration would (Linear OSS-1836).
import { Adjustment, AdjustmentType, Discount } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';

import { roundMoney } from '@vendure/core';
import {
    applyTaxShare,
    convertTaxBasis,
    getTaxShare,
    grossPriceOf,
    netPriceOf,
    StoredTaxLine,
} from './tax-utils';

import { TaxRateLine } from './order-price-snapshot-types';

/**
 * The pricing inputs of an order line. `OrderLine` has this shape, so an entity or a plain
 * object can be passed. The functions in this file hold the price arithmetic of `OrderLine`,
 * `ShippingLine`, `Surcharge` and the default order totals; the entity getters call them.
 */
export interface OrderLinePricingInput {
    listPrice: number;
    listPriceIncludesTax: boolean;
    quantity: number;
    orderPlacedQuantity?: number;
    /**
     * Reads the adjustments of a v3 row, whose order-level shares are stored for the placed
     * quantity. See `quantityBasisFor()`. No v4 code path sets it: it is set by the specs that
     * compare these functions with the v3 arithmetic, and is kept for the v3 to v4 data migration,
     * which converts stored v3 rows.
     */
    v3PlacedQuantityBasis?: boolean;
    adjustments: Adjustment[];
    taxLines: readonly StoredTaxLine[];
    quotedLinePrice?: number | null;
    quotedQuantity?: number | null;
}

/**
 * The pricing input of an order line, with the given adjustments in place of its own, and
 * without `v3PlacedQuantityBasis`.
 */
export function pricingInputOf(
    line: Omit<OrderLinePricingInput, 'adjustments' | 'v3PlacedQuantityBasis'>,
    adjustments: Adjustment[],
): OrderLinePricingInput {
    return {
        listPrice: line.listPrice,
        listPriceIncludesTax: line.listPriceIncludesTax,
        quantity: line.quantity,
        orderPlacedQuantity: line.orderPlacedQuantity,
        adjustments,
        taxLines: line.taxLines,
        quotedLinePrice: line.quotedLinePrice,
        quotedQuantity: line.quotedQuantity,
    };
}

export interface ShippingLinePricingInput {
    listPrice: number;
    listPriceIncludesTax: boolean;
    adjustments: Adjustment[];
    taxLines: readonly StoredTaxLine[];
}

export interface SurchargePricingInput {
    listPrice: number;
    listPriceIncludesTax: boolean;
    taxLines: readonly StoredTaxLine[];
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

export function taxRateOf(taxLines: readonly TaxRateLine[] | undefined): number {
    return summate((taxLines ?? []) as TaxRateLine[], 'taxRate');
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
 * Whether the line has fewer units than were placed. The order discount step keeps the part of
 * such a line's share that belongs to its cancelled units with them.
 */
export function hasCancelledUnits(
    line: Pick<OrderLinePricingInput, 'orderPlacedQuantity' | 'quantity'>,
): boolean {
    return (line.orderPlacedQuantity ?? 0) > line.quantity;
}

/**
 * The quantity that `adjustment.amount` (a line total) should be divided by to get a correct
 * per-unit share. A stored adjustment is a total for the line's current quantity, and a
 * cancellation removes the share of the cancelled units, so the basis is the current
 * `quantity`.
 *
 * v3 stored the `DISTRIBUTED_ORDER_PROMOTION` and `OTHER` adjustments of a line for its placed
 * quantity and divided them on read (#5127). `v3PlacedQuantityBasis` reads such rows: item
 * promotions follow the current quantity, the other types the larger of the placed and the
 * current quantity.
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
    // An empty line has no units to divide across; every caller discards the result in that
    // case, and 1 keeps a future caller that forgets from producing NaN (cf. #5101).
    return basis === 0 ? 1 : basis;
}

/**
 * The adjustments of the line that `adjustments` selects: for `quantity` units of a quoted line,
 * or per unit otherwise.
 */
function orderLineAdjustmentTotal(
    line: OrderLinePricingInput,
    quantity: number,
    quoted: boolean,
    adjustments?: LineAdjustmentFilter,
): number {
    if (!adjustments || line.quantity <= 0) {
        return 0;
    }
    let total = 0;
    for (const adjustment of line.adjustments ?? []) {
        if (adjustments === 'all' || adjustments === adjustment.type) {
            const basis = quantityBasisFor(line, adjustment);
            total += quoted ? scaleAmount(adjustment.amount, quantity, basis) : adjustment.amount / basis;
        }
    }
    return total;
}

/**
 * The price of `quantity` units of the line, net or gross, with no adjustments, the `PROMOTION`
 * adjustments, or all of them. A line with a quote is priced from the quote, scaled to `quantity`.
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
    const adjustmentTotal = orderLineAdjustmentTotal(line, quantity, quoted, adjustments);
    // Rescaled promotions are rounded to whole units, so they can exceed the scaled quote.
    const total = quoted ? Math.max(0, amount + adjustmentTotal) : amount + adjustmentTotal;
    const roundingQuantity = quoted ? 1 : quantity;
    const listPriceBasis = !!line.listPriceIncludesTax;
    const taxShare = withTax === listPriceBasis ? undefined : getTaxShare(line.taxLines);
    if (taxShare == null) {
        return roundMoney(lineWithTaxBasis(line, total, withTax), roundingQuantity);
    }
    // With absolute tax amounts, the tax is that amount's share of this exact total, rounded
    // once. On the prorated line total it is exactly the stored amount.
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
 * The line's adjustments as discounts, net and gross.
 */
export function orderLineDiscounts(line: OrderLinePricingInput): Discount[] {
    // Group discounts together, so that it does not list a new
    // discount row for each item in the line
    const groupedDiscounts = new Map<string, Discount>();
    // See `quantityBasisFor()` for the quantity basis used per adjustment type. A
    // quantity of 0 (e.g. a fully-cancelled line added by an OrderModification, which keeps
    // `orderPlacedQuantity` at 0 too, per #5097) has no units left to hold a discount,
    // regardless of what the stored adjustment amount is.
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
    // Not rounded, so a percentage discount on the unit matches the same discount on the line.
    return lineWithTaxBasis(line, line.listPrice, withTax);
}

export function orderLineUnitPriceChangeSinceAdded(
    line: OrderLinePricingInput & { initialListPrice: number },
    withTax: boolean,
): number {
    const { initialListPrice, listPriceIncludesTax } = line;
    const taxRate = taxRateOf(line.taxLines);
    let initialPrice = initialListPrice;
    if (withTax && !listPriceIncludesTax) {
        initialPrice = grossPriceOf(initialListPrice, taxRate);
    } else if (!withTax && listPriceIncludesTax) {
        initialPrice = netPriceOf(initialListPrice, taxRate);
    }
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
 * The prices of a shipping line. `price` is not rounded when the list price includes tax and no
 * tax amounts are stored: it is the unrounded net value.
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
 * The order totals with the tax of each part rounded on its own: the prorated
 * line prices make up `subTotal`, and the discounted shipping prices make up `shipping`.
 * Surcharges are not part of either.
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

/**
 * @description
 * Writes rate-based prices into the stored price fields of an in-memory Order that was built from
 * inputs and never priced: the line, shipping line and surcharge prices, and the order totals. It
 * is for mock and test orders, such as email previews. A real Order is priced by the
 * {@link OrderPricingStrategy}. The adjustments are read in the basis of `listPrice`, and the tax
 * lines and the tax summary are left as they are.
 *
 * @example
 * ```ts
 * const order = applyRateBasedPrices(new Order({ lines: [...], shippingLines: [...] }));
 * ```
 *
 * @since 4.0.0
 */
export function applyRateBasedPrices<
    T extends {
        lines?: OrderLinePricingInput[];
        shippingLines?: ShippingLinePricingInput[];
        surcharges?: SurchargePricingInput[];
    },
>(order: T): T {
    for (const line of order.lines ?? []) {
        Object.assign(line, orderLinePriceValues(line));
    }
    for (const shippingLine of order.shippingLines ?? []) {
        Object.assign(shippingLine, shippingLinePriceValues(shippingLine));
    }
    let surchargeTotal = 0;
    let surchargeTotalWithTax = 0;
    for (const surcharge of order.surcharges ?? []) {
        const values = surchargePriceValues(surcharge);
        Object.assign(surcharge, values);
        surchargeTotal += values.price;
        surchargeTotalWithTax += values.priceWithTax;
    }
    const totals = rateBasedOrderTotals(order);
    Object.assign(order, totals, {
        surchargeTotal,
        surchargeTotalWithTax,
        total: totals.subTotal + surchargeTotal + totals.shipping,
        totalWithTax: totals.subTotalWithTax + surchargeTotalWithTax + totals.shippingWithTax,
    });
    return order;
}
