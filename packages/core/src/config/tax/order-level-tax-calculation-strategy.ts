import { OrderTaxSummary, TaxLine } from '@vendure/common/lib/generated-types';

import { hasTaxAmounts, sumTaxAmounts, taxPayableOn } from '../../common/tax-utils';
import { Order } from '../../entity/order/order.entity';

import { OrderTaxCalculationStrategy, OrderTaxRounding } from './order-tax-calculation-strategy';

interface TaxGroup {
    rate: number;
    description: string;
    netBase: number;
    /** The part of `netBase` whose tax is derived from the rate. */
    rateBase: number;
    /** Tax from absolute TaxLine amounts, which is not derived from the rate. */
    fixedTax: number;
}

/**
 * @description
 * An {@link OrderTaxCalculationStrategy} that groups net subtotals by tax rate
 * and rounds once per group. This eliminates per-line rounding accumulation errors
 * present in the {@link DefaultOrderTaxCalculationStrategy}.
 *
 * This approach is required by certain jurisdictions and ERP systems that expect
 * tax to be calculated on the subtotal per tax rate rather than per line.
 *
 * Vendure rounds the tax of each rate group once, and then spreads it over the lines of the
 * group by largest remainder, so that every minor unit is on a line and the lines add up to the
 * order totals. The tax of one line can therefore differ by one minor unit from its net price
 * times the rate. A line whose price includes tax keeps its gross price, and its net price takes
 * the difference. This also applies to shipping lines and surcharges. The strategy has no effect
 * when the tax amounts come from `TaxLineCalculationStrategy.calculateOrderTaxLines()`.
 *
 * @example
 * ```ts
 * import { OrderLevelTaxCalculationStrategy, VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   taxOptions: {
 *     orderTaxCalculationStrategy: new OrderLevelTaxCalculationStrategy(),
 *   },
 * };
 * ```
 *
 * @docsCategory tax
 * @docsPage OrderTaxCalculationStrategy
 * @since 3.6.0
 */
export class OrderLevelTaxCalculationStrategy implements OrderTaxCalculationStrategy {
    readonly taxRounding: OrderTaxRounding = 'rate-group';

    calculateTaxSummary(order: Order): OrderTaxSummary[] {
        const { subTotalGroups, shippingGroups } = this.groupOrder(order);

        const merged = new Map<string, TaxGroup & { tax: number }>();
        for (const groups of [subTotalGroups, shippingGroups]) {
            for (const [key, group] of groups) {
                const roundedTax = this.groupTax(group);
                const existing = merged.get(key);
                if (existing) {
                    existing.netBase += group.netBase;
                    existing.tax += roundedTax;
                } else {
                    merged.set(key, { ...group, tax: roundedTax });
                }
            }
        }
        const taxSummary: OrderTaxSummary[] = [];
        for (const [, group] of merged) {
            taxSummary.push({
                taxRate: group.rate,
                description: group.description,
                taxBase: group.netBase,
                taxTotal: group.tax,
            });
        }
        return taxSummary;
    }

    private groupOrder(order: Order) {
        let subTotal = 0;
        let shipping = 0;
        const subTotalGroups = new Map<string, TaxGroup>();
        const shippingGroups = new Map<string, TaxGroup>();

        for (const line of order.lines ?? []) {
            subTotal += line.proratedLinePrice;
            this.accumulateIntoGroups(
                subTotalGroups,
                line.taxLines,
                line.proratedLinePrice,
                line.proratedLineTax,
            );
        }
        for (const surcharge of order.surcharges ?? []) {
            subTotal += surcharge.price;
            this.accumulateIntoGroups(
                subTotalGroups,
                surcharge.taxLines,
                surcharge.price,
                surcharge.priceWithTax - surcharge.price,
            );
        }
        for (const shippingLine of order.shippingLines ?? []) {
            shipping += shippingLine.discountedPrice;
            this.accumulateIntoGroups(
                shippingGroups,
                shippingLine.taxLines,
                shippingLine.discountedPrice,
                shippingLine.discountedPriceWithTax - shippingLine.discountedPrice,
            );
        }

        return { subTotal, subTotalGroups, shipping, shippingGroups };
    }

    private groupTax(group: TaxGroup): number {
        return Math.round(group.fixedTax + taxPayableOn(group.rateBase, group.rate));
    }

    /**
     * When every TaxLine of a line has an absolute `amount`, that tax is added to the group as it is,
     * split between the TaxLines by their amounts. Otherwise the line's base is taxed at the rate.
     */
    private accumulateIntoGroups(
        groups: Map<string, TaxGroup>,
        taxLines: TaxLine[] | undefined,
        lineNetBase: number,
        lineTax: number,
    ) {
        if (!taxLines?.length) {
            return;
        }
        const hasAmounts = hasTaxAmounts(taxLines);
        const amountTotal = hasAmounts ? sumTaxAmounts(taxLines) : 0;
        for (const taxLine of taxLines) {
            const key = `${taxLine.description}:${taxLine.taxRate}`;
            const fixedTax =
                hasAmounts && amountTotal !== 0 ? (lineTax * (taxLine.amount ?? 0)) / amountTotal : 0;
            const rateBase = hasAmounts ? 0 : lineNetBase;
            const existing = groups.get(key);
            if (existing) {
                existing.netBase += lineNetBase;
                existing.rateBase += rateBase;
                existing.fixedTax += fixedTax;
            } else {
                groups.set(key, {
                    rate: taxLine.taxRate,
                    description: taxLine.description,
                    netBase: lineNetBase,
                    rateBase,
                    fixedTax,
                });
            }
        }
    }
}
