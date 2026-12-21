import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';

import { InternalServerError } from '../../../../common/error/errors';
import { roundMoney } from '../../../../common/round-money';
import { sumTaxAmounts } from '../../../../common/tax-utils';
import type { OrderLinePriceResult } from '../../../../config/order/order-pricing-strategy';
import type { ChargeTaxLines, PricedCharge, PricedTaxLine } from '../order-price-snapshot-types';

/**
 * @description
 * Options for {@link reconcileGrossAmounts}.
 *
 * @docsCategory orders
 * @docsPage reconcileGrossAmounts
 * @since 4.0.0
 */
export interface ReconcileGrossAmountsOptions {
    /**
     * The quantity of the line, used to set the display unit prices again from the line totals.
     */
    quantity: number;
    /**
     * Which side of the line stands. With `'net'`, the net amounts are kept and the gross amounts
     * are the net plus the tax. With `'gross'`, the gross amounts are kept and the net amounts are
     * the gross minus the tax. Use `'gross'` for a line whose price includes tax.
     */
    basis: 'net' | 'gross';
    /**
     * The tax lines of each charge that is taxed on its own rather than like its line, matched by
     * `adjustmentSource`. Their amounts are not part of the line's `taxLines`. A charge that is not
     * on the line, or is listed twice, throws.
     */
    charges?: ChargeTaxLines[];
}

/**
 * @description
 * Sets the tax of a priced order line to tax amounts from an external source, such as an ERP or a
 * tax engine, and spreads that tax over the line's price, each of its adjustments and each charge
 * that is taxed like the line. The kept side (see `basis`) does not change. The other side of the
 * line price and of each adjustment and charge is the kept side plus or minus its share of the tax,
 * so that the gross and net chains of the line add up to the cent and the final level carries
 * exactly the given tax.
 *
 * Each share is the step in the cumulative tax, which is the tax in proportion to the kept value
 * at that level. A line whose prorated value is zero has nothing to spread over: its earlier levels
 * keep the tax from its rates.
 *
 * A charge listed in `options.charges` gets those tax lines as its own and is left out of the
 * spread. Its tax is not part of the result's `taxLines`: the line's `taxLines` and the tax lines of
 * its charges together add up to the tax of the line's prorated value.
 *
 * Item-level (`PROMOTION`) adjustments must come first in `line.adjustments`, as Vendure orders
 * them. The display unit prices of the side that moves follow the line totals; the kept side's unit
 * prices are unchanged. The prorated unit prices include the charges, as the prorated line price
 * does.
 *
 * Use it for tax amounts that differ from the line's own rate tax, such as amounts from an ERP or
 * a tax that is rounded once for a group of lines. The rate tax of a single line already adds up,
 * and reconciling it would only move rounding.
 *
 * @example
 * ```ts
 * const priced = reconcileGrossAmounts(rateBasedLine, erpTaxLines, {
 *     quantity: orderLine.quantity,
 *     basis: orderLine.listPriceIncludesTax ? 'gross' : 'net',
 * });
 * ```
 *
 * @docsCategory orders
 * @docsPage reconcileGrossAmounts
 * @docsWeight 0
 * @since 4.0.0
 */
export function reconcileGrossAmounts(
    line: OrderLinePriceResult,
    taxLines: PricedTaxLine[],
    options: ReconcileGrossAmountsOptions,
): OrderLinePriceResult {
    const { quantity, basis } = options;
    const ownTaxLines = new Map((options.charges ?? []).map(c => [c.adjustmentSource, c.taxLines]));
    if (ownTaxLines.size !== (options.charges ?? []).length) {
        throw new InternalServerError(
            `a charge of OrderLine ${String(line.orderLineId)} has tax lines more than once`,
        );
    }
    for (const source of ownTaxLines.keys()) {
        if (!line.charges.some(c => c.adjustmentSource === source)) {
            throw new InternalServerError(`charge ${source} is not on OrderLine ${String(line.orderLineId)}`);
        }
    }
    const spreadCharges = line.charges.filter(c => !ownTaxLines.has(c.adjustmentSource));
    const steps: Array<{ amount: number; amountWithTax: number }> = [...line.adjustments, ...spreadCharges];
    const rateNet = [line.linePrice];
    const rateGross = [line.linePriceWithTax];
    steps.forEach((step, i) => {
        rateNet.push(rateNet[i] + step.amount);
        rateGross.push(rateGross[i] + step.amountWithTax);
    });
    const { net, gross } = spreadTaxOverLevels(
        rateNet,
        rateGross,
        sumTaxAmounts(taxLines),
        basis === 'gross',
    );

    const adjustments = line.adjustments.map((adjustment, i) => ({
        ...adjustment,
        amount: net[i + 1] - net[i],
        amountWithTax: gross[i + 1] - gross[i],
    }));
    const offset = line.adjustments.length;
    const charges: PricedCharge[] = line.charges.map(charge => {
        const own = ownTaxLines.get(charge.adjustmentSource);
        if (own) {
            const tax = sumTaxAmounts(own);
            return basis === 'gross'
                ? { ...charge, amount: charge.amountWithTax - tax, taxLines: own }
                : { ...charge, amountWithTax: charge.amount + tax, taxLines: own };
        }
        const k = offset + spreadCharges.indexOf(charge);
        return { ...charge, amount: net[k + 1] - net[k], amountWithTax: gross[k + 1] - gross[k] };
    });

    // The prorated unit prices include the charges, as the prorated line price does, so their tax
    // is the tax of the line and of every charge.
    const lastLevel = steps.length;
    const promotionLevel = line.adjustments.filter(a => a.type === AdjustmentType.PROMOTION).length;
    const ownCharges = charges.filter(c => ownTaxLines.has(c.adjustmentSource));
    const ownChargeTax = summate(ownCharges, 'amountWithTax') - summate(ownCharges, 'amount');
    const levelTax = [
        gross[0] - net[0],
        gross[promotionLevel] - net[promotionLevel],
        gross[lastLevel] - net[lastLevel] + ownChargeTax,
    ];
    // The display unit prices of the side that moved follow the line totals.
    const moved = (keptUnit: number, tax: number) =>
        basis === 'gross' ? keptUnit - roundMoney(tax / quantity) : keptUnit + roundMoney(tax / quantity);
    const units = quantity
        ? basis === 'gross'
            ? {
                  unitPrice: moved(line.unitPriceWithTax, levelTax[0]),
                  discountedUnitPrice: moved(line.discountedUnitPriceWithTax, levelTax[1]),
                  proratedUnitPrice: moved(line.proratedUnitPriceWithTax, levelTax[2]),
              }
            : {
                  unitPriceWithTax: moved(line.unitPrice, levelTax[0]),
                  discountedUnitPriceWithTax: moved(line.discountedUnitPrice, levelTax[1]),
                  proratedUnitPriceWithTax: moved(line.proratedUnitPrice, levelTax[2]),
              }
        : {};
    return {
        ...line,
        linePrice: net[0],
        linePriceWithTax: gross[0],
        adjustments,
        charges,
        taxLines,
        ...units,
    };
}

/**
 * The net and gross values of a part at each level (its price, then after each adjustment) when
 * its tax comes from outside the rates. The kept side stays and the other side is the kept side
 * plus or minus the tax at that level. The tax at a level is in proportion to the kept value at
 * that level, so the final level gets exactly `tax` and no single step carries the difference. A
 * part whose final kept value is zero has nothing to spread over: its earlier levels keep the rate
 * tax.
 */
export function spreadTaxOverLevels(
    rateNet: number[],
    rateGross: number[],
    tax: number,
    keepGross: boolean,
): { net: number[]; gross: number[] } {
    const kept = keepGross ? rateGross : rateNet;
    const lastKept = kept[kept.length - 1];
    const taxes = kept.map((value, i) => {
        if (i === kept.length - 1) {
            return tax;
        }
        return lastKept === 0 ? rateGross[i] - rateNet[i] : roundMoney((tax * value) / lastKept);
    });
    return keepGross
        ? { net: rateGross.map((g, i) => g - taxes[i]), gross: rateGross }
        : { net: rateNet, gross: rateNet.map((n, i) => n + taxes[i]) };
}
