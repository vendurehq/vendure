import { TaxLine } from '@vendure/common/lib/generated-types';
import {
    CalculateTaxLinesArgs,
    largestRemainder,
    Order,
    OrderTaxLinesResult,
    RequestContext,
    TaxLineCalculationStrategy,
} from '@vendure/core';

/**
 * A Vertex-style tax engine (VTX-1, OSS-1825). Each jurisdiction's tax is the rate on the invoice
 * total, rounded once ("invoice rounding"). The rounded tax is then spread over the parts by
 * largest remainder: a tax-rounding difference goes to the lines, not to a rounding part. Vertex
 * itself, by default, puts the whole difference on one line; a strategy that wants that returns it
 * as is, since the amounts of `calculateOrderTaxLines` are taken as they are.
 */
export interface VertexJurisdiction {
    name: string;
    rate: number;
}

export const texasAustin: VertexJurisdiction[] = [
    { name: 'Texas', rate: 6.25 },
    { name: 'Travis County', rate: 1 },
    { name: 'Austin MTA', rate: 0.75 },
];

export class FakeVertexTaxLineStrategy implements TaxLineCalculationStrategy {
    /** Each call to `calculateOrderTaxLines`, as Vertex sees one invoice. */
    invoices: Array<Array<{ jurisdiction: string; base: number; tax: number }>> = [];

    constructor(private jurisdictions: VertexJurisdiction[] = texasAustin) {}

    /** Step 2 (promotions) uses the rates only, without amounts. */
    calculate(_args: CalculateTaxLinesArgs): TaxLine[] {
        return this.jurisdictions.map(j => ({ description: j.name, taxRate: j.rate }));
    }

    async calculateOrderTaxLines(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult> {
        const parts = [
            ...order.lines.map(line => ({ kind: 'line' as const, id: line.id, net: line.proratedLinePrice })),
            ...(order.shippingLines ?? []).map(s => ({
                kind: 'shipping' as const,
                id: s.id,
                net: s.discountedPrice,
            })),
            ...(order.surcharges ?? []).map(s => ({ kind: 'surcharge' as const, id: s.id, net: s.price })),
        ];
        const taxLines = parts.map(() => [] as OrderTaxLinesResult['lines'][number]['taxLines']);
        const invoice = [];
        for (const j of this.jurisdictions) {
            const base = parts.reduce((total, p) => total + p.net, 0);
            const tax = Math.round((base * j.rate) / 100);
            const amounts = largestRemainder(
                parts.map(p => (p.net * j.rate) / 100),
                tax,
            );
            parts.forEach((p, i) =>
                taxLines[i].push({
                    description: j.name,
                    taxRate: j.rate,
                    amount: amounts[i],
                    taxBase: p.net,
                }),
            );
            invoice.push({ jurisdiction: j.name, base, tax });
        }
        this.invoices.push(invoice);
        return {
            lines: parts.flatMap((p, i) =>
                p.kind === 'line' ? [{ orderLineId: p.id, taxLines: taxLines[i] }] : [],
            ),
            shippingLines: parts.flatMap((p, i) =>
                p.kind === 'shipping' ? [{ shippingLineId: p.id, taxLines: taxLines[i] }] : [],
            ),
            surcharges: parts.flatMap((p, i) =>
                p.kind === 'surcharge' ? [{ surchargeId: p.id, taxLines: taxLines[i] }] : [],
            ),
        };
    }
}
