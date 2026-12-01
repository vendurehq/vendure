import type { OrderLinePriceResult } from '../../config/order/order-pricing-strategy';

/**
 * @description
 * Spreads a line's final tax over its price, each discount and each charge that is taxed like the
 * line, so that the gross chain adds up to the cent (RFC OSS-1571, 6.5, "Gross amounts when the ERP
 * sets the tax"). Use it when the tax amounts come from an ERP or a tax engine, so the gross values
 * before discounts are no longer known from a rate.
 *
 * * `basis: 'net'` (a net-priced line): the net amounts stand. Each part's share of the tax is
 *   its share of the prorated net value, by largest remainder.
 * * `basis: 'gross'` (a gross-priced line): the gross amounts stand, and the tax is spread by share
 *   of the prorated gross value. Each part's net is its gross minus its share.
 *
 * A charge with its own tax lines keeps them and isn't part of the spread. A line whose prorated
 * value is zero has no basis for a spread, so it's returned unchanged, with its rate-based
 * values.
 *
 * The unit prices for display are set again from the line totals.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export function reconcileGrossAmounts(
    line: OrderLinePriceResult,
    quantity: number,
    basis: 'net' | 'gross' = 'net',
): OrderLinePriceResult {
    const tax = line.taxLines.reduce((total, t) => total + t.amount, 0);
    const charges = line.charges.filter(c => !c.taxLines?.length);
    const parts = [
        { net: line.linePrice, gross: line.linePriceWithTax },
        ...line.adjustments.map(a => ({ net: a.amount, gross: a.amountWithTax })),
        ...charges.map(c => ({ net: c.amount, gross: c.amountWithTax })),
    ];
    const weights = parts.map(p => (basis === 'net' ? p.net : p.gross));
    const total = weights.reduce((a, b) => a + b, 0);
    if (total === 0) {
        return line;
    }
    const shares = spreadByLargestRemainder(
        weights.map(w => (tax * w) / total),
        tax,
    );
    const reconciled = parts.map((p, i) =>
        basis === 'net'
            ? { net: p.net, gross: p.net + shares[i] }
            : { net: p.gross - shares[i], gross: p.gross },
    );
    const [price, ...rest] = reconciled;
    const adjustments = line.adjustments.map((a, i) => ({
        ...a,
        amount: rest[i].net,
        amountWithTax: rest[i].gross,
    }));
    const chargeParts = rest.slice(line.adjustments.length);
    const reconciledCharges = line.charges.map(c => {
        const k = charges.indexOf(c);
        return k === -1 ? c : { ...c, amount: chargeParts[k].net, amountWithTax: chargeParts[k].gross };
    });
    const discounted = {
        net: price.net + sumBy(adjustments.filter(isItemDiscount), 'amount'),
        gross: price.gross + sumBy(adjustments.filter(isItemDiscount), 'amountWithTax'),
    };
    const prorated = {
        net:
            discounted.net +
            sumBy(
                adjustments.filter(a => !isItemDiscount(a)),
                'amount',
            ) +
            sumBy(reconciledCharges, 'amount'),
        gross:
            discounted.gross +
            sumBy(
                adjustments.filter(a => !isItemDiscount(a)),
                'amountWithTax',
            ) +
            sumBy(reconciledCharges, 'amountWithTax'),
    };
    const unit = (value: number) => (quantity ? Math.round(value / quantity) : 0);
    return {
        ...line,
        linePrice: price.net,
        linePriceWithTax: price.gross,
        adjustments,
        charges: reconciledCharges,
        unitPrice: unit(price.net),
        unitPriceWithTax: unit(price.gross),
        discountedUnitPrice: unit(discounted.net),
        discountedUnitPriceWithTax: unit(discounted.gross),
        proratedUnitPrice: unit(prorated.net),
        proratedUnitPriceWithTax: unit(prorated.gross),
    };
}

function isItemDiscount(a: { type: string }) {
    return a.type === 'PROMOTION';
}

function sumBy<T>(items: T[], key: keyof T): number {
    return items.reduce((total, item) => total + (item[key] as unknown as number), 0);
}

/**
 * Rounds each value towards minus infinity, then hands the rest out by largest remainder, so the
 * results add up to `target`.
 */
function spreadByLargestRemainder(exact: number[], target: number): number[] {
    const floors = exact.map(v => Math.floor(v + 1e-9));
    let remaining = target - floors.reduce((a, b) => a + b, 0);
    const order = exact
        .map((v, i) => ({ i, r: v - floors[i] }))
        .sort((a, b) => (remaining >= 0 ? b.r - a.r : a.r - b.r) || a.i - b.i);
    const result = [...floors];
    for (let k = 0; remaining !== 0 && order.length; k++) {
        result[order[k % order.length].i] += remaining > 0 ? 1 : -1;
        remaining += remaining > 0 ? -1 : 1;
    }
    return result;
}
