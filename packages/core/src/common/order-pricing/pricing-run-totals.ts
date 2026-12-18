import { OrderTaxRounding } from '../../config/tax/order-tax-rounding';
import { Order, OrderLine } from '../../entity';

import { priceReadState, readWithFrozenPriceInputs } from './frozen-price-reads';
import { lineRateTaxLines, PricedPart, pricingRunTotals, rateTaxAmounts } from './group-rounded-tax';
import { TaxRateLine } from './order-price-snapshot-types';
import { cachedPriceValues } from './part-price-cache';
import { orderLinePriceValues, RateBasedOrderTotals } from './price-arithmetic';

/**
 * The totals of the last full recalculation of an Order, with each line's share of `subTotal`,
 * so that a change to one line can update them. Only for `'line'` tax rounding and whole amounts.
 */
interface LineShares {
    totals: RateBasedOrderTotals;
    lines: Map<OrderLine, { net: number; gross: number }>;
}

const lineShares = new WeakMap<Order, LineShares>();

/**
 * @description
 * Sets the order totals of a pricing run (`subTotal` and `shipping`, rounded as `taxRounding`
 * says) and the amount of every tax line, from the rates, on the Order. With `rates`, the parts
 * get those rates first.
 */
export function recalculatePricingRunTotals(
    order: Order,
    taxRounding: OrderTaxRounding,
    rates?: Map<PricedPart, TaxRateLine[]>,
) {
    if (rates) {
        // Replaced by the amounts below, before any code outside this function runs.
        for (const [part, taxLines] of rates) {
            part.taxLines = taxLines.map(taxLine => ({ ...taxLine, amount: 0 }));
        }
    }
    const { totals, amounts, shares } = readWithFrozenPriceInputs(order, () => {
        const runTotals = pricingRunTotals(order, taxRounding);
        return {
            totals: runTotals,
            amounts: rateTaxAmounts(order, taxRounding),
            shares: taxRounding === 'line' ? lineSharesOf(order, runTotals) : undefined,
        };
    });
    for (const [part, taxLines] of amounts) {
        part.taxLines = taxLines;
    }
    setTotals(order, totals);
    if (shares) {
        lineShares.set(order, shares);
    } else {
        lineShares.delete(order);
    }
}

/**
 * @description
 * The same as {@link recalculatePricingRunTotals} after a change to `line` alone, such as a new
 * adjustment: it updates that line's tax lines and its share of the totals. Without `'line'` tax
 * rounding, or when an amount isn't a whole number (whose sum depends on the order of the
 * additions), it recalculates everything.
 */
export function recalculatePricingRunLine(order: Order, line: OrderLine, taxRounding: OrderTaxRounding) {
    const shares = taxRounding === 'line' ? lineShares.get(order) : undefined;
    const previous = shares?.lines.get(line);
    if (!shares || !previous) {
        return recalculatePricingRunTotals(order, taxRounding);
    }
    const { share, taxLines } = readWithFrozenPriceInputs(order, () => ({
        share: lineShareOf(order, line),
        taxLines: lineRateTaxLines(order, line),
    }));
    if (!share) {
        return recalculatePricingRunTotals(order, taxRounding);
    }
    line.taxLines = taxLines;
    shares.totals.subTotal += share.net - previous.net;
    shares.totals.subTotalWithTax += share.gross - previous.gross;
    shares.lines.set(line, share);
    setTotals(order, shares.totals);
}

function setTotals(order: Order, totals: RateBasedOrderTotals) {
    order.subTotal = totals.subTotal;
    order.subTotalWithTax = totals.subTotalWithTax;
    order.shipping = totals.shipping;
    order.shippingWithTax = totals.shippingWithTax;
}

function lineShareOf(order: Order, line: OrderLine): { net: number; gross: number } | undefined {
    const values = cachedPriceValues(line, orderLinePriceValues, priceReadState(order).epoch);
    const share = { net: values.proratedLinePrice, gross: values.proratedLinePriceWithTax };
    return Number.isSafeInteger(share.net) && Number.isSafeInteger(share.gross) ? share : undefined;
}

function lineSharesOf(order: Order, totals: RateBasedOrderTotals): LineShares | undefined {
    if (!Number.isSafeInteger(totals.subTotal) || !Number.isSafeInteger(totals.subTotalWithTax)) {
        return undefined;
    }
    const lines = new Map<OrderLine, { net: number; gross: number }>();
    for (const line of order.lines ?? []) {
        const share = lineShareOf(order, line);
        if (!share) {
            return undefined;
        }
        lines.set(line, share);
    }
    // Its own copy, which recalculatePricingRunLine updates.
    return { totals: { ...totals }, lines };
}
