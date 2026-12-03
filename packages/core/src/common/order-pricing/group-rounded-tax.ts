import { summate } from '@vendure/common/lib/shared-utils';

import { OrderTaxRounding } from '../../config/tax/order-tax-calculation-strategy';
import { Order, OrderLine, ShippingLine, Surcharge } from '../../entity';
import { InternalServerError } from '../error/errors';
import { roundMoney } from '../round-money';
import { grossPriceOf, netPriceOf, sumTaxAmounts } from '../tax-utils';

import { ChargeTaxLines, PricedCharge, SnapshotTaxLine, TaxRateLine } from './order-price-snapshot-types';
import {
    orderLinePriceValues,
    rateBasedOrderTotals,
    shippingLinePriceValues,
    surchargePriceValues,
} from './price-arithmetic';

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
 * set of groups, and shipping lines another, as the tax summary of
 * `OrderLevelTaxCalculationStrategy` groups them. The tax of a charge
 * with its own tax lines is returned in `charges`. Without `withCharges`, the charges are left
 * out, as for the totals that promotions test.
 */
export function groupRoundedTax(order: Order, withCharges = true): GroupRoundedTax {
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
        const taxedLikeLine = lineCharges.filter(c => !c.taxLines?.length);
        lineParts.push({
            key: line,
            taxLines: line.taxLines ?? [],
            net: orderLinePriceValues(line).proratedLinePrice + summate(taxedLikeLine, 'amount'),
        });
        for (const charge of lineCharges.filter(c => c.taxLines?.length)) {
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
            net: surchargePriceValues(part).price,
        })),
    ]);
    run(
        (order.shippingLines ?? []).map(part => ({
            key: part,
            taxLines: part.taxLines ?? [],
            net: shippingLinePriceValues(part).discountedPrice,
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
            const v = orderLinePriceValues(part);
            return { part, net: v.proratedLinePrice, gross: v.proratedLinePriceWithTax };
        }),
    );
    const shipping = totals(
        (order.shippingLines ?? []).map(part => {
            const v = shippingLinePriceValues(part);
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
    const rounded = taxRounding === 'rate-group' ? groupRoundedTax(order).parts : undefined;
    const result = new Map<PricedPart, SnapshotTaxLine[]>();
    const set = (part: PricedPart, fromRates: () => SnapshotTaxLine[]) =>
        result.set(part, withAmounts(part.taxLines ?? [], rounded?.get(part) ?? fromRates()));
    for (const line of order.lines ?? []) {
        set(line, () => {
            const v = orderLinePriceValues(line);
            const taxedLikeLine = priceChargesFromRates(line).filter(c => !c.taxLines?.length);
            const chargeTax = summate(taxedLikeLine, 'amountWithTax') - summate(taxedLikeLine, 'amount');
            return splitTax(line.taxLines, v.proratedLinePriceWithTax - v.proratedLinePrice + chargeTax);
        });
    }
    for (const shippingLine of order.shippingLines ?? []) {
        set(shippingLine, () => {
            const v = shippingLinePriceValues(shippingLine);
            return splitTax(shippingLine.taxLines, v.discountedPriceWithTax - v.discountedPrice);
        });
    }
    for (const surcharge of order.surcharges ?? []) {
        set(surcharge, () => {
            const v = surchargePriceValues(surcharge);
            return splitTax(surcharge.taxLines, v.priceWithTax - v.price);
        });
    }
    return result;
}

/**
 * The tax lines with the amounts of `amounts`, matched by description and rate in order, so that
 * the other fields of each tax line, such as its code, stay as they are.
 */
function withAmounts(
    taxLines: readonly TaxRateLine[],
    amounts: readonly SnapshotTaxLine[],
): SnapshotTaxLine[] {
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

/**
 * The line's charges, priced from the rates. The amount on the side of the line's price basis
 * stands, and the other side follows from the rates. A charge with its own tax lines is taxed at
 * those rates and gets their amounts. Any other charge is taxed at the line's rates, and its tax is
 * part of the line's tax lines.
 */
export function priceChargesFromRates(line: OrderLine): PricedCharge[] {
    const gross = !!line.listPriceIncludesTax;
    return (line.charges ?? []).map(charge => {
        const own = charge.taxLines?.length ? charge.taxLines : undefined;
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
