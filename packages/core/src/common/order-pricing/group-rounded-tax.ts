import { summate } from '@vendure/common/lib/shared-utils';

import { OrderTaxRounding } from '../../config/tax/order-tax-rounding';
import { Order, OrderLine, ShippingLine, Surcharge } from '../../entity';
import { InternalServerError } from '../error/errors';
import { roundMoney } from '../round-money';
import { grossPriceOf, netPriceOf, sumTaxAmounts } from '../tax-utils';

import { priceReadState } from './frozen-price-reads';
import {
    ChargeTaxLines,
    isTaxedLikeLine,
    PricedCharge,
    SnapshotTaxLine,
    TaxRateLine,
} from './order-price-snapshot-types';
import { cachedPriceValues, memoizedRateTaxLines } from './part-price-cache';
import {
    orderLinePriceValues,
    rateBasedOrderTotals,
    shippingLinePriceValues,
    surchargePriceValues,
} from './price-arithmetic';

/** The price values of a part, kept while its pricing inputs are unchanged. */
const lineValues = (line: OrderLine, epoch: number | undefined) =>
    cachedPriceValues(line, orderLinePriceValues, epoch);
const shippingValues = (shippingLine: ShippingLine, epoch: number | undefined) =>
    cachedPriceValues(shippingLine, shippingLinePriceValues, epoch);
const surchargeValues = (surcharge: Surcharge, epoch: number | undefined) =>
    cachedPriceValues(surcharge, surchargePriceValues, epoch);

/** The group-rounded tax of each part, and of each charge with its own tax lines. */
export interface GroupRoundedTax {
    parts: Map<PricedPart, SnapshotTaxLine[]>;
    charges: Map<OrderLine, ChargeTaxLines[]>;
}

export type PricedPart = OrderLine | ShippingLine | Surcharge;

/**
 * @description
 * Rounds the tax once per rate group. Every cent must be on
 * a part, so the group's tax is spread over its parts by largest remainder. Lines (with the
 * charges taxed like them), the charges with their own tax lines and the surcharges form one
 * set of groups, and shipping lines another. The tax of a charge
 * with its own tax lines is returned in `charges`. Without `withCharges`, the charges are left
 * out, as for the totals that promotions test.
 */
export function groupRoundedTax(order: Order, withCharges = true): GroupRoundedTax {
    const { epoch } = priceReadState(order);
    type Part = { key: object; taxLines: readonly TaxRateLine[]; net: number };
    type Entry = { key: object; taxLine: TaxRateLine; exact: number };
    const amounts = new Map<object, SnapshotTaxLine[]>();
    const run = (entriesToRound: Part[]) => {
        const groups = new Map<string, Entry[]>();
        for (const { key, taxLines, net } of entriesToRound) {
            amounts.set(key, []);
            for (const taxLine of taxLines) {
                const group = `${taxLine.description}:${taxLine.taxRate}`;
                const entries = groups.get(group) ?? [];
                entries.push({ key, taxLine, exact: (net * taxLine.taxRate) / 100 });
                groups.set(group, entries);
            }
        }
        for (const entries of groups.values()) {
            const target = Math.round(entries.reduce((total, e) => total + e.exact, 0));
            const spread = largestRemainder(
                entries.map(e => e.exact),
                target,
            );
            entries.forEach((e, i) =>
                amounts.get(e.key)?.push({
                    description: e.taxLine.description,
                    taxRate: e.taxLine.taxRate,
                    amount: spread[i],
                }),
            );
        }
    };
    const ownTaxCharges: Array<{ line: OrderLine; key: object; adjustmentSource: string }> = [];
    const lineParts: Part[] = [];
    for (const line of order.lines ?? []) {
        const lineCharges = withCharges ? priceChargesFromRates(line) : [];
        const taxedLikeLine = lineCharges.filter(isTaxedLikeLine);
        lineParts.push({
            key: line,
            taxLines: line.taxLines ?? [],
            net: lineValues(line, epoch).proratedLinePrice + summate(taxedLikeLine, 'amount'),
        });
        for (const charge of lineCharges.filter(c => !isTaxedLikeLine(c))) {
            const key = {};
            ownTaxCharges.push({ line, key, adjustmentSource: charge.adjustmentSource });
            lineParts.push({ key, taxLines: charge.taxLines ?? [], net: charge.amount });
        }
    }
    run([
        ...lineParts,
        ...(order.surcharges ?? []).map(part => ({
            key: part,
            taxLines: part.taxLines ?? [],
            net: surchargeValues(part, epoch).price,
        })),
    ]);
    run(
        (order.shippingLines ?? []).map(part => ({
            key: part,
            taxLines: part.taxLines ?? [],
            net: shippingValues(part, epoch).discountedPrice,
        })),
    );
    const chargeTax = new Map<OrderLine, ChargeTaxLines[]>();
    for (const { line, key, adjustmentSource } of ownTaxCharges) {
        chargeTax.set(line, [
            ...(chargeTax.get(line) ?? []),
            { adjustmentSource, taxLines: amounts.get(key) ?? [] },
        ]);
    }
    const parts = new Map<PricedPart, SnapshotTaxLine[]>(
        [...(order.lines ?? []), ...(order.surcharges ?? []), ...(order.shippingLines ?? [])].map(part => [
            part,
            amounts.get(part) ?? [],
        ]),
    );
    return { parts, charges: chargeTax };
}

/**
 * @description
 * The order totals during a pricing run: `subTotal` from the prorated line prices and `shipping`
 * from the discounted shipping prices, with the tax rounded as `taxRounding` says. Surcharges and
 * line charges are not part of either.
 */
export function pricingRunTotals(order: Order, taxRounding: OrderTaxRounding = 'line') {
    return taxRounding === 'rate-group' ? groupRoundedOrderTotals(order) : rateBasedOrderTotals(order);
}

/**
 * @description
 * The order totals with the tax rounded once per rate group, as {@link groupRoundedTax} rounds
 * it. A gross-priced part keeps its gross and the group-rounded tax moves its net. The line
 * charges are left out, so a promotion tests and discounts the goods only.
 */
export function groupRoundedOrderTotals(order: Order) {
    const { epoch } = priceReadState(order);
    const tax = groupRoundedTax(order, false).parts;
    const totals = (parts: Array<{ part: PricedPart; net: number; gross: number }>) =>
        parts.reduce(
            (t, { part, net, gross }) => {
                const partTax = sumTaxAmounts(tax.get(part) ?? []);
                return part.listPriceIncludesTax
                    ? { net: t.net + gross - partTax, gross: t.gross + gross }
                    : { net: t.net + net, gross: t.gross + net + partTax };
            },
            { net: 0, gross: 0 },
        );
    const sub = totals(
        (order.lines ?? []).map(part => {
            const v = lineValues(part, epoch);
            return { part, net: v.proratedLinePrice, gross: v.proratedLinePriceWithTax };
        }),
    );
    const shipping = totals(
        (order.shippingLines ?? []).map(part => {
            const v = shippingValues(part, epoch);
            return { part, net: v.discountedPrice, gross: v.discountedPriceWithTax };
        }),
    );
    return {
        subTotal: sub.net,
        subTotalWithTax: sub.gross,
        shipping: shipping.net,
        shippingWithTax: shipping.gross,
    };
}

/**
 * @description
 * The tax of every part of the Order at its current value, from its rates, rounded as
 * `taxRounding` says: the tax of an OrderLine's prorated value (with the charges taxed like it),
 * of a ShippingLine's discounted price and of a Surcharge's price. Each tax line keeps its
 * description, rate and code. The charges with their own tax lines keep theirs.
 */
export function rateTaxAmounts(
    order: Order,
    taxRounding: OrderTaxRounding = 'line',
): Map<PricedPart, SnapshotTaxLine[]> {
    const { epoch } = priceReadState(order);
    const rounded = taxRounding === 'rate-group' ? groupRoundedTax(order).parts : undefined;
    const result = new Map<PricedPart, SnapshotTaxLine[]>();
    // Each part's tax from its rates depends on that part alone, so it is kept while the part's
    // inputs are unchanged. Rounding per rate group couples the parts, so it is computed each time.
    const set = (part: PricedPart, fromRates: () => SnapshotTaxLine[]) =>
        result.set(
            part,
            rounded
                ? withAmounts(part.taxLines ?? [], rounded.get(part) ?? fromRates())
                : memoizedRateTaxLines(part, () => withAmounts(part.taxLines ?? [], fromRates())),
        );
    for (const line of order.lines ?? []) {
        set(line, () => lineTaxFromRates(line, epoch));
    }
    for (const shippingLine of order.shippingLines ?? []) {
        set(shippingLine, () => {
            const v = shippingValues(shippingLine, epoch);
            return splitTax(shippingLine.taxLines, v.discountedPriceWithTax - v.discountedPrice);
        });
    }
    for (const surcharge of order.surcharges ?? []) {
        set(surcharge, () => {
            const v = surchargeValues(surcharge, epoch);
            return splitTax(surcharge.taxLines, v.priceWithTax - v.price);
        });
    }
    return result;
}

/**
 * @description
 * The tax lines of one OrderLine of the Order at its current value, with its tax rounded on its
 * own, as {@link rateTaxAmounts} gives them for `'line'` rounding.
 */
export function lineRateTaxLines(order: Order, line: OrderLine): SnapshotTaxLine[] {
    const { epoch } = priceReadState(order);
    return memoizedRateTaxLines(line, () => withAmounts(line.taxLines ?? [], lineTaxFromRates(line, epoch)));
}

/** The tax of the line's prorated value, with the charges taxed like it, split over its rates. */
function lineTaxFromRates(line: OrderLine, epoch: number | undefined): SnapshotTaxLine[] {
    const v = lineValues(line, epoch);
    const taxedLikeLine = priceChargesFromRates(line).filter(isTaxedLikeLine);
    const chargeTax = summate(taxedLikeLine, 'amountWithTax') - summate(taxedLikeLine, 'amount');
    return splitTax(line.taxLines, v.proratedLinePriceWithTax - v.proratedLinePrice + chargeTax);
}

/**
 * The tax lines with the amounts of `amounts`, matched by description and rate in order, so that
 * the other fields of each tax line, such as its code, stay as they are.
 */
function withAmounts(
    taxLines: readonly TaxRateLine[],
    amounts: readonly SnapshotTaxLine[],
): SnapshotTaxLine[] {
    if (sameRates(taxLines, amounts)) {
        // Each tax line has the amount at its own position, as the matching below gives it.
        return taxLines.map(({ description, taxRate, code }, i) => {
            const amount = amounts[i].amount;
            return code != null ? { description, taxRate, code, amount } : { description, taxRate, amount };
        });
    }
    const byKey = new Map<string, number[]>();
    for (const a of amounts) {
        const key = `${a.description}:${a.taxRate}`;
        byKey.set(key, [...(byKey.get(key) ?? []), a.amount]);
    }
    return taxLines.map(({ description, taxRate, code }) => {
        const amount = byKey.get(`${description}:${taxRate}`)?.shift();
        if (amount == null) {
            // The amounts are computed from these same tax lines, so each one has an amount.
            throw new InternalServerError(
                `No tax amount was computed for the tax line "${description}" at ${taxRate}%`,
            );
        }
        return { description, taxRate, ...(code != null ? { code } : {}), amount };
    });
}

/** Whether `amounts` has the description and rate of each tax line, in the same order. */
function sameRates(taxLines: readonly TaxRateLine[], amounts: readonly SnapshotTaxLine[]): boolean {
    if (taxLines.length !== amounts.length) {
        return false;
    }
    for (let i = 0; i < taxLines.length; i++) {
        if (
            taxLines[i].description !== amounts[i].description ||
            taxLines[i].taxRate !== amounts[i].taxRate ||
            amounts[i].amount == null
        ) {
            return false;
        }
    }
    return true;
}

/**
 * The line's charges, priced from the rates. The amount on the side of the line's price basis
 * stands, and the other side follows from the rates. A charge with its own tax lines is taxed at
 * those rates and gets their amounts. Any other charge is taxed at the line's rates, and its tax is
 * part of the line's tax lines.
 */
export function priceChargesFromRates(line: OrderLine): PricedCharge[] {
    const gross = !!line.listPriceIncludesTax;
    return (line.charges ?? []).map(charge => {
        // Without tax lines of its own, a charge is taxed like its line. An empty array is no tax.
        const own = charge.taxLines;
        const rate = (own ?? line.taxLines ?? []).reduce((total, t) => total + t.taxRate, 0);
        const kept = gross ? charge.amountWithTax : charge.amount;
        const other = roundMoney(gross ? netPriceOf(kept, rate) : grossPriceOf(kept, rate));
        const amount = gross ? other : kept;
        const amountWithTax = gross ? kept : other;
        const { taxLines: _taxLines, ...rest } = charge;
        return own
            ? { ...rest, amount, amountWithTax, taxLines: splitTax(own, amountWithTax - amount) }
            : { ...rest, amount, amountWithTax };
    });
}

/**
 * Splits a part's tax over its tax lines by rate, by largest remainder, so the amounts add up to
 * the tax exactly (I2).
 */
export function splitTax(taxLines: readonly TaxRateLine[] | undefined, tax: number): SnapshotTaxLine[] {
    const lines = taxLines ?? [];
    if (!lines.length) {
        return [];
    }
    const totalRate = lines.reduce((total, t) => total + t.taxRate, 0);
    const exact = lines.map(t => (totalRate === 0 ? tax / lines.length : (tax * t.taxRate) / totalRate));
    const amounts = largestRemainder(exact, tax);
    return lines.map((t, i) => ({ description: t.description, taxRate: t.taxRate, amount: amounts[i] }));
}

/**
 * Rounds each value down, then gives the remaining units to the largest remainders, so the
 * results add up to `target`. Works for negative values.
 */
export function largestRemainder(exact: number[], target: number): number[] {
    const floors = exact.map(value => Math.floor(value + 1e-9));
    let remaining = target - floors.reduce((total, value) => total + value, 0);
    const order = exact
        .map((value, i) => ({ i, remainder: value - floors[i] }))
        .sort(
            (a, b) => (remaining >= 0 ? b.remainder - a.remainder : a.remainder - b.remainder) || a.i - b.i,
        );
    const result = [...floors];
    let k = 0;
    while (remaining !== 0 && order.length) {
        const { i } = order[k % order.length];
        result[i] += remaining > 0 ? 1 : -1;
        remaining += remaining > 0 ? -1 : 1;
        k++;
    }
    return result;
}
