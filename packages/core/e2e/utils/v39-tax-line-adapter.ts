import {
    CalculateTaxLinesArgs,
    Order,
    OrderTaxLinesResult,
    RequestContext,
    TaxLineCalculationStrategy,
    TaxRate,
} from '@vendure/core';

/**
 * Test-only (spike A, OSS-1605). Not public API: design decision 9b Q1 drops the 3.9 hooks.
 *
 * Wraps a 3.9-style {@link TaxLineCalculationStrategy}, whose `calculate()`,
 * `calculateShippingLineTaxLines()` and `calculateSurchargeTaxLines()` return absolute tax
 * amounts, as a v4 strategy:
 *
 * - `calculate()` returns the rates only, which the pipeline uses to judge promotions (step 2).
 * - `calculateOrderTaxLines()` asks the 3.9 hooks for the amounts of every part of the priced
 *   Order (step 5).
 *
 * Parts without a 3.9 hook are left out of the result, so the pipeline derives their tax from the
 * rates, as 3.9 did. The 3.9 hook gets the line's rate as an `applicableTaxRate` with the name and value of its tax
 * line, which is what a 3.9 strategy reads.
 */
export function adaptV39TaxLineCalculationStrategy(
    legacy: TaxLineCalculationStrategy,
): TaxLineCalculationStrategy {
    const ratesOnly = <T extends { amount?: unknown }>(taxLines: T[]) =>
        taxLines.map(({ amount, ...rest }) => rest);
    return {
        async calculate(args: CalculateTaxLinesArgs) {
            return ratesOnly(await legacy.calculate(args));
        },
        async calculateOrderTaxLines(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult> {
            const result: OrderTaxLinesResult = { lines: [], shippingLines: [], surcharges: [] };
            for (const orderLine of order.lines ?? []) {
                const [rate] = orderLine.taxLines ?? [];
                const applicableTaxRate = new TaxRate({ name: rate?.description, value: rate?.taxRate ?? 0 });
                const taxLines = await legacy.calculate({ ctx, order, orderLine, applicableTaxRate });
                result.lines.push({ orderLineId: orderLine.id, taxLines: withAmounts(taxLines) });
            }
            for (const shippingLine of order.shippingLines ?? []) {
                if (!legacy.calculateShippingLineTaxLines) {
                    break;
                }
                const taxLines = await legacy.calculateShippingLineTaxLines({
                    ctx,
                    order,
                    shippingLine,
                    taxLines: ratesOnly(shippingLine.taxLines ?? []),
                });
                result.shippingLines.push({
                    shippingLineId: shippingLine.id,
                    taxLines: withAmounts(taxLines),
                });
            }
            for (const surcharge of order.surcharges ?? []) {
                if (!legacy.calculateSurchargeTaxLines) {
                    break;
                }
                const taxLines = await legacy.calculateSurchargeTaxLines({
                    ctx,
                    order,
                    surcharge,
                    taxLines: ratesOnly(surcharge.taxLines ?? []),
                });
                result.surcharges.push({ surchargeId: surcharge.id, taxLines: withAmounts(taxLines) });
            }
            return result;
        },
    };
}

function withAmounts(taxLines: Array<{ description: string; taxRate: number; amount?: number | null }>) {
    if (taxLines.some(t => t.amount == null)) {
        throw new Error('The 3.9 adapter needs a tax amount on every tax line');
    }
    return taxLines.map(t => ({
        description: t.description,
        taxRate: t.taxRate,
        amount: t.amount as number,
    }));
}
