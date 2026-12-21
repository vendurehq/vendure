import { Adjustment, AdjustmentType, Discount } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';

import { roundMoney } from '../round-money';
import { convertTaxBasis, grossPriceOf, netPriceOf, StoredTaxLine } from '../tax-utils';

import { priceReadState } from './frozen-price-reads';
import { loadedLinePrice } from './loaded-line-price';
import { TaxRateLine } from './order-price-snapshot-types';
import { cachedPriceValues } from './part-price-cache';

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
    adjustments: Adjustment[];
    taxLines: readonly StoredTaxLine[];
    quotedLinePrice?: number | null;
    quotedQuantity?: number | null;
}

/**
 * The pricing input of an order line, with the given adjustments in place of its own.
 */
export function pricingInputOf(
    line: Omit<OrderLinePricingInput, 'adjustments'>,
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

/**
 * The quote that a line is priced from. A quote holds only for the quantity it was given for: once
 * the quantity changes and nothing quotes the line again, the line is priced at its stored unit
 * price times the new quantity, rounded as an unquoted line. The stored unit price is the line's
 * `listPrice`: `setOrderLinePrices` sets a quoted line's list price to the quote's unit price, and
 * only it and the copy-back of a run write the list price.
 *
 * The quote is the one from `OrderPricingInput.linePrices` earlier in this request, or else the price
 * before discounts that the line had when it was loaded, in the tax basis of its list price, when
 * that isn't a whole number of list prices. A line priced from its list price prices the same
 * without a quote, and a line that wasn't loaded has no stored price.
 */
export function lineQuoteOf(
    line: OrderLinePricingInput,
): Pick<OrderLinePricingInput, 'quotedLinePrice' | 'quotedQuantity'> {
    const none = { quotedLinePrice: null, quotedQuantity: null };
    if (line.quotedLinePrice !== undefined) {
        return line.quotedLinePrice != null && line.quotedQuantity === line.quantity
            ? { quotedLinePrice: line.quotedLinePrice, quotedQuantity: line.quotedQuantity }
            : none;
    }
    const stored = loadedLinePrice(line);
    if (!stored || stored.quantity !== line.quantity || line.quantity <= 0) {
        return none;
    }
    // A whole number of list prices is the price of an unquoted line, possibly stored for another
    // quantity: a quantity can be saved before the line is priced for it. Such a row can be the
    // same as a quoted one (2 units at 2 saved as 3 units, or a quote of 6 for 4 units), so no
    // rule that reads the row is exact. This one misreads a quote only when its unit price is at
    // most half its quantity in minor units, and then by at most half a minor unit per unit. A quote
    // of exactly the list price times the quantity prices the same either way.
    // It assumes that the MoneyStrategy stores an unquoted line at a whole number of list prices,
    // as DefaultMoneyStrategy and per-unit rounding do. A strategy that rounds the line total to a
    // step (cash rounding, say) stores other totals, and such a line is read as a quote of its
    // stored price for its stored quantity.
    const price = line.listPriceIncludesTax ? stored.linePriceWithTax : stored.linePrice;
    const listPrices = line.listPrice > 0 ? price / line.listPrice : NaN;
    return price > 0 && !Number.isInteger(listPrices)
        ? { quotedLinePrice: price, quotedQuantity: line.quantity }
        : none;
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
 * The quantity that an adjustment's `amount` (a line total) is divided by to get a per-unit share.
 * A stored adjustment is a total for the line's current quantity, and a cancellation removes the
 * share of the cancelled units, so the basis is the current `quantity`.
 */
export function quantityBasisFor(line: Pick<OrderLinePricingInput, 'quantity'>): number {
    // An empty line has no units to divide across; every caller discards the result in that
    // case, and 1 keeps a future caller that forgets from producing NaN (cf. #5101).
    return line.quantity === 0 ? 1 : line.quantity;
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
            const basis = quantityBasisFor(line);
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
    const total = orderLineTotal(line, quote, quantity, adjustments);
    return roundMoney(lineWithTaxBasis(line, total, withTax), quote ? 1 : quantity);
}

/**
 * The unrounded total of `quantity` units of the line in the basis of its list price, as
 * {@link orderLinePrice} rounds it.
 */
function orderLineTotal(
    line: OrderLinePricingInput,
    quote: { price: number; quantity: number } | undefined,
    quantity: number,
    adjustments?: LineAdjustmentFilter,
): number {
    const quoted = quote != null;
    const amount = quote ? scaleAmount(quote.price, quantity, quote.quantity) : line.listPrice;
    const adjustmentTotal = orderLineAdjustmentTotal(line, quantity, quoted, adjustments);
    // Rescaled promotions are rounded to whole units, so they can exceed the scaled quote.
    return quoted ? Math.max(0, amount + adjustmentTotal) : amount + adjustmentTotal;
}

/**
 * Every price of the line: each value is {@link orderLinePrice} for its quantity, tax basis and
 * adjustments. The totals that the values share are computed once.
 */
export function orderLinePriceValues(line: OrderLinePricingInput): OrderLinePriceValues {
    const q = line.quantity;
    const P = AdjustmentType.PROMOTION;
    const quote = getQuote(line);
    const lineQuantity = quote ? 1 : q;
    const taxRate = taxRateOf(line.taxLines);
    const gross = !!line.listPriceIncludesTax;
    const net = (total: number, quantity: number) =>
        roundMoney(gross ? netPriceOf(total, taxRate) : total, quantity);
    const withTax = (total: number, quantity: number) =>
        roundMoney(gross ? total : grossPriceOf(total, taxRate), quantity);
    const unit = orderLineTotal(line, quote, 1);
    const discountedUnit = orderLineTotal(line, quote, 1, P);
    const proratedUnit = orderLineTotal(line, quote, 1, 'all');
    // Without a quote, the total doesn't depend on the quantity: it is rounded for it.
    const full = quote ? orderLineTotal(line, quote, q) : unit;
    const discounted = quote ? orderLineTotal(line, quote, q, P) : discountedUnit;
    const prorated = quote ? orderLineTotal(line, quote, q, 'all') : proratedUnit;
    return {
        unitPrice: net(unit, 1),
        unitPriceWithTax: withTax(unit, 1),
        discountedUnitPrice: net(discountedUnit, 1),
        discountedUnitPriceWithTax: withTax(discountedUnit, 1),
        proratedUnitPrice: net(proratedUnit, 1),
        proratedUnitPriceWithTax: withTax(proratedUnit, 1),
        linePrice: net(full, lineQuantity),
        linePriceWithTax: withTax(full, lineQuantity),
        discountedLinePrice: net(discounted, lineQuantity),
        discountedLinePriceWithTax: withTax(discounted, lineQuantity),
        proratedLinePrice: net(prorated, lineQuantity),
        proratedLinePriceWithTax: withTax(prorated, lineQuantity),
    };
}

/**
 * The line's adjustments as discounts, net and gross.
 */
export function orderLineDiscounts(line: OrderLinePricingInput): Discount[] {
    // Group discounts together, so that it does not list a new
    // discount row for each item in the line
    const groupedDiscounts = new Map<string, Discount>();
    // A stored adjustment is a total for the line's quantity. A quantity of 0 (e.g. a
    // fully-cancelled line added by an OrderModification, which keeps `orderPlacedQuantity` at 0
    // too, per #5097) has no units left to hold a discount, regardless of what the stored
    // adjustment amount is.
    for (const adjustment of line.adjustments ?? []) {
        const discountGroup = groupedDiscounts.get(adjustment.adjustmentSource);
        const lineAdjustmentAmount = line.quantity === 0 ? 0 : adjustment.amount;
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
    return convertTaxBasis(value, withTax, taxRateOf(line.taxLines));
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
        convertTaxBasis(value, withTax, taxRateOf(surcharge.taxLines));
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
    const { epoch } = priceReadState(order);
    let subTotal = 0;
    let subTotalWithTax = 0;
    for (const line of order.lines ?? []) {
        const values = cachedPriceValues(line, orderLinePriceValues, epoch);
        subTotal += values.proratedLinePrice;
        subTotalWithTax += values.proratedLinePriceWithTax;
    }
    let shipping = 0;
    let shippingWithTax = 0;
    for (const shippingLine of order.shippingLines ?? []) {
        const values = cachedPriceValues(shippingLine, shippingLinePriceValues, epoch);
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
 * @docsCategory orders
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
