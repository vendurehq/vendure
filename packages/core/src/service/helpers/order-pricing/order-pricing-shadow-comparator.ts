import type { OrderPriceSnapshot, OrderPricingViolation } from './order-price-snapshot';
import type { ShadowPricingRun } from './order-pricing-runner';
import { Discount } from '@vendure/common/lib/generated-types';
import { appendFileSync } from 'fs';

import { RequestContext } from '../../../api/common/request-context';
import { hasTaxAmounts } from '../../../common/tax-utils';
import { getConfig } from '../../../config/config-helpers';
import { OrderLevelTaxCalculationStrategy } from '../../../config/tax/order-level-tax-calculation-strategy';
import { Order } from '../../../entity/order/order.entity';

/**
 * The categories of an expected difference between the v4 snapshot and the v3 getters
 * (OSS-1605, "Done when"), plus the ones the shadow run finds.
 */
export type ShadowDiffCategory =
    | 'derived-values'
    | 'order-level-tax-spread'
    | 'rounded-once'
    | 'tax-amounts-api'
    | 'line-prices-all-lines'
    | 'rates-reread'
    | 'unexplained';

/**
 * @description
 * Test only (spike A). Compares the snapshot with the v3 getters after every pricing run, field
 * by field, and appends each difference to the JSONL file in `VENDURE_PRICING_SHADOW_LOG`.
 */
export class OrderPricingShadowComparator {
    constructor(private file: string) {}

    compare(
        ctx: RequestContext,
        order: Order,
        snapshot: OrderPriceSnapshot,
        violations: OrderPricingViolation[],
        run: ShadowPricingRun,
    ) {
        const base = this.base(order);
        const records: any[] = [];
        const orderLevelTax =
            getConfig().taxOptions.orderTaxCalculationStrategy instanceof OrderLevelTaxCalculationStrategy;
        const linePricesForAllLines =
            !!getConfig().orderOptions.orderItemPriceCalculationStrategy.calculateLinePrices;
        const diff = (part: string, field: string, legacy: any, value: any, category: ShadowDiffCategory) => {
            if (legacy !== value) {
                records.push({ ...base, kind: 'diff', part, field, legacy, snapshot: value, category });
            }
        };
        const classify = (legacy: any, field: string, fallback: ShadowDiffCategory, amounts = false) => {
            if (typeof legacy === 'number' && !Number.isInteger(legacy)) {
                return 'rounded-once';
            }
            if (amounts) {
                return 'tax-amounts-api';
            }
            if (orderLevelTax && /WithTax|tax|Tax/.test(field)) {
                return 'order-level-tax-spread';
            }
            return fallback;
        };

        const linesById = new Map((order.lines ?? []).map(l => [String(l.id), l]));
        // Step 2 reads the current rate for every line. v3 keeps the stored rate of a line the
        // update didn't touch.
        const rateOf = (taxLines: Array<{ taxRate: number }>) => taxLines.reduce((t, l) => t + l.taxRate, 0);
        const reread = new Set(
            snapshot.lines
                .filter(ls => {
                    const line = linesById.get(String(ls.orderLineId));
                    return line && rateOf(line.taxLines ?? []) !== rateOf(ls.taxLines);
                })
                .map(ls => String(ls.orderLineId)),
        );
        for (const ls of snapshot.lines) {
            const line = linesById.get(String(ls.orderLineId));
            if (!line) {
                records.push({
                    ...base,
                    kind: 'structure',
                    part: `OrderLine:${String(ls.orderLineId)}`,
                    side: 'snapshot-only',
                });
                continue;
            }
            const part = `OrderLine:${String(line.id)}`;
            const amounts = hasTaxAmounts(line.taxLines) || line.isQuoted();
            const fallback: ShadowDiffCategory = linePricesForAllLines
                ? 'line-prices-all-lines'
                : 'unexplained';
            if (reread.has(String(line.id))) {
                for (const field of [
                    'linePriceWithTax',
                    'proratedLinePriceWithTax',
                    'unitPriceWithTax',
                ] as const) {
                    diff(part, field, line[field], ls[field], 'rates-reread');
                }
                continue;
            }
            for (const field of [
                'linePrice',
                'linePriceWithTax',
                'discountedLinePrice',
                'discountedLinePriceWithTax',
                'proratedLinePrice',
                'proratedLinePriceWithTax',
                'unitPrice',
                'unitPriceWithTax',
                'discountedUnitPrice',
                'discountedUnitPriceWithTax',
                'proratedUnitPrice',
                'proratedUnitPriceWithTax',
            ] as const) {
                diff(part, field, line[field], ls[field], classify(line[field], field, fallback, amounts));
            }
            const tax = ls.taxLines.reduce((total, t) => total + t.amount, 0);
            diff(
                part,
                'proratedLineTax',
                line.proratedLineTax,
                tax,
                classify(line.proratedLineTax, 'tax', fallback, amounts),
            );
            this.compareDiscounts(part, line.discounts, ls.adjustments, diff, (legacy, field) =>
                classify(legacy, field, amounts ? 'tax-amounts-api' : 'derived-values', amounts),
            );
        }
        for (const line of order.lines ?? []) {
            if (!snapshot.lines.some(ls => String(ls.orderLineId) === String(line.id))) {
                records.push({
                    ...base,
                    kind: 'structure',
                    part: `OrderLine:${String(line.id)}`,
                    side: 'legacy-only',
                });
            }
        }

        const shippingById = new Map((order.shippingLines ?? []).map(s => [String(s.id), s]));
        for (const ss of snapshot.shippingLines) {
            const shippingLine = shippingById.get(String(ss.shippingLineId));
            if (!shippingLine) {
                records.push({
                    ...base,
                    kind: 'structure',
                    part: `ShippingLine:${String(ss.shippingLineId)}`,
                    side: 'snapshot-only',
                });
                continue;
            }
            const part = `ShippingLine:${String(shippingLine.id)}`;
            const amounts = hasTaxAmounts(shippingLine.taxLines);
            for (const field of [
                'price',
                'priceWithTax',
                'discountedPrice',
                'discountedPriceWithTax',
            ] as const) {
                diff(
                    part,
                    field,
                    shippingLine[field],
                    ss[field],
                    classify(shippingLine[field], field, 'unexplained', amounts),
                );
            }
            this.compareDiscounts(part, shippingLine.discounts, ss.discounts, diff, (legacy, field) =>
                classify(legacy, field, 'derived-values', amounts),
            );
        }
        for (const shippingLine of order.shippingLines ?? []) {
            if (!snapshot.shippingLines.some(ss => String(ss.shippingLineId) === String(shippingLine.id))) {
                records.push({
                    ...base,
                    kind: 'structure',
                    part: `ShippingLine:${String(shippingLine.id)}`,
                    side: 'legacy-only',
                });
            }
        }
        for (const sur of snapshot.surcharges) {
            const surcharge = (order.surcharges ?? []).find(s => String(s.id) === String(sur.surchargeId));
            if (!surcharge) {
                records.push({
                    ...base,
                    kind: 'structure',
                    part: `Surcharge:${String(sur.surchargeId)}`,
                    side: 'snapshot-only',
                });
                continue;
            }
            const part = `Surcharge:${String(surcharge.id)}`;
            const amounts = hasTaxAmounts(surcharge.taxLines);
            diff(
                part,
                'price',
                surcharge.price,
                sur.price,
                classify(surcharge.price, 'price', 'unexplained', amounts),
            );
            diff(
                part,
                'priceWithTax',
                surcharge.priceWithTax,
                sur.priceWithTax,
                classify(surcharge.priceWithTax, 'priceWithTax', 'unexplained', amounts),
            );
        }

        // Order totals. v4's subTotal excludes surcharges, so they are compared like for like.
        const orderAmounts =
            (order.lines ?? []).some(l => hasTaxAmounts(l.taxLines) || l.isQuoted()) ||
            [...(order.shippingLines ?? []), ...(order.surcharges ?? [])].some(p =>
                hasTaxAmounts(p.taxLines),
            );
        const totals: Array<[string, number, number]> = [
            ['subTotal', order.subTotal, snapshot.subTotal + snapshot.surchargeTotal],
            [
                'subTotalWithTax',
                order.subTotalWithTax,
                snapshot.subTotalWithTax + snapshot.surchargeTotalWithTax,
            ],
            ['shipping', order.shipping, snapshot.shipping],
            ['shippingWithTax', order.shippingWithTax, snapshot.shippingWithTax],
            ['total', order.subTotal + (order.shipping || 0), snapshot.total],
            ['totalWithTax', order.subTotalWithTax + (order.shippingWithTax || 0), snapshot.totalWithTax],
        ];
        for (const [field, legacy, value] of totals) {
            diff(
                'Order',
                field,
                legacy,
                value,
                reread.size ? 'rates-reread' : classify(legacy, field, 'unexplained', orderAmounts),
            );
        }
        try {
            const legacySummary = order.taxSummary;
            const key = (r: { description: string; taxRate: number }) => `${r.description}:${r.taxRate}`;
            const snapshotRows = new Map<string, { taxBase: number; taxTotal: number }>();
            for (const row of snapshot.taxSummary) {
                const existing = snapshotRows.get(key(row));
                snapshotRows.set(key(row), {
                    taxBase: (existing?.taxBase ?? 0) + row.taxBase,
                    taxTotal: (existing?.taxTotal ?? 0) + row.taxTotal,
                });
            }
            for (const row of legacySummary) {
                const s = snapshotRows.get(key(row));
                const cat = (v: number, f: string) =>
                    reread.size ? 'rates-reread' : classify(v, f, 'unexplained', orderAmounts);
                diff(
                    'Order',
                    `taxSummary[${key(row)}].taxBase`,
                    row.taxBase,
                    s?.taxBase,
                    cat(row.taxBase, 'taxBase'),
                );
                diff(
                    'Order',
                    `taxSummary[${key(row)}].taxTotal`,
                    row.taxTotal,
                    s?.taxTotal,
                    cat(row.taxTotal, 'taxTotal'),
                );
                snapshotRows.delete(key(row));
            }
            for (const [k, s] of snapshotRows) {
                if (s.taxBase !== 0 || s.taxTotal !== 0) {
                    diff(
                        'Order',
                        `taxSummary[${k}]`,
                        undefined,
                        JSON.stringify(s),
                        reread.size ? 'rates-reread' : 'unexplained',
                    );
                }
            }
        } catch (e: any) {
            records.push({ ...base, kind: 'error', where: 'taxSummary', message: String(e?.message) });
        }
        const legacyPromotions = (order.promotions ?? [])
            .map(p => String(p.id))
            .sort()
            .join(',');
        const snapshotPromotions = snapshot.promotions
            .map(p => String(p.id))
            .sort()
            .join(',');
        diff('Order', 'promotions', legacyPromotions, snapshotPromotions, 'unexplained');

        records.push({
            ...base,
            kind: 'run',
            reason: run.reason,
            options: run.options,
            lines: snapshot.lines.length,
            orderLevelDiscounts: snapshot.orderLevelDiscounts?.length ?? 0,
            violations: violations.map(v => `${v.invariant} ${v.part}: ${v.message}`),
        });
        this.write(records);
    }

    logStructure(ctx: RequestContext, order: Order, unmatched: string[]) {
        this.write(
            unmatched.map(part => ({
                ...this.base(order),
                kind: 'structure',
                part,
                side: 'write-unmatched',
            })),
        );
    }

    logError(ctx: RequestContext, order: Order, error: any) {
        this.write([
            {
                ...this.base(order),
                kind: 'error',
                message: String(error?.message),
                stack: String(error?.stack ?? '')
                    .split('\n')
                    .slice(0, 6)
                    .join('\n'),
            },
        ]);
    }

    private compareDiscounts(
        part: string,
        legacy: Discount[],
        adjustments: OrderPriceSnapshot['lines'][number]['adjustments'],
        diff: (part: string, field: string, legacy: any, value: any, category: ShadowDiffCategory) => void,
        classify: (legacy: number, field: string) => ShadowDiffCategory,
    ) {
        const grouped = new Map<string, { amount: number; amountWithTax: number }>();
        for (const a of adjustments) {
            const g = grouped.get(a.adjustmentSource) ?? { amount: 0, amountWithTax: 0 };
            g.amount += a.amount;
            g.amountWithTax += a.amountWithTax;
            grouped.set(a.adjustmentSource, g);
        }
        for (const d of legacy) {
            const g = grouped.get(d.adjustmentSource);
            diff(
                part,
                `discounts[${d.adjustmentSource}].amount`,
                d.amount,
                g?.amount,
                classify(d.amount, 'amount'),
            );
            diff(
                part,
                `discounts[${d.adjustmentSource}].amountWithTax`,
                d.amountWithTax,
                g?.amountWithTax,
                classify(d.amountWithTax, 'amountWithTax'),
            );
        }
    }

    private base(order: Order) {
        const worker = (globalThis as any).__vitest_worker__;
        return {
            file: worker?.filepath ? String(worker.filepath).split('/').pop() : undefined,
            test: worker?.current?.name,
            orderId: String(order.id),
            orderCode: order.code,
        };
    }

    private write(records: any[]) {
        if (records.length) {
            appendFileSync(this.file, records.map(r => JSON.stringify(r)).join('\n') + '\n');
        }
    }
}

let comparator: OrderPricingShadowComparator | undefined | null = null;

export function getShadowComparator(): OrderPricingShadowComparator | undefined {
    if (comparator === null) {
        const file = process.env.VENDURE_PRICING_SHADOW_LOG;
        comparator = file ? new OrderPricingShadowComparator(file) : undefined;
    }
    return comparator;
}
