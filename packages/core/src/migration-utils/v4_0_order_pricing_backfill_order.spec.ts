import { Adjustment, AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { orderLinePriceValues } from '../common/order-pricing/price-arithmetic';
import { ensureConfigLoaded } from '../config/config-helpers';
import { OrderLine } from '../entity/order-line/order-line.entity';

import {
    backfillV3Order,
    V3OrderLineRow,
    V3OrderRows,
    V3ShippingLineRow,
    V3SurchargeRow,
    v4ColumnValues,
} from './v4_0_order_pricing_backfill_order';
import { V4_ORDER_PRICING_SNAPSHOT_COLUMNS } from './v4_0_order_pricing_snapshot_columns';
import { V3OrderLine, V3ShippingLine, V3Surcharge } from './v4_0_order_pricing_v3_arithmetic';

const adj = (type: AdjustmentType, amount: number, source = `PROMOTION:${type}`): Adjustment => ({
    adjustmentSource: source,
    type,
    description: type,
    amount,
});
const vat = (taxRate: number, extra: Partial<TaxLine> = {}): TaxLine => ({
    description: `VAT ${taxRate}`,
    taxRate,
    ...extra,
});

let nextId = 1;
function line(input: Partial<V3OrderLineRow> = {}): V3OrderLineRow {
    return {
        id: nextId++,
        listPrice: 1000,
        listPriceIncludesTax: false,
        initialListPrice: 1000,
        quantity: 2,
        orderPlacedQuantity: 2,
        adjustments: [],
        taxLines: [vat(20)],
        ...input,
    };
}
function shippingLine(input: Partial<V3ShippingLineRow> = {}): V3ShippingLineRow {
    return {
        id: nextId++,
        listPrice: 500,
        listPriceIncludesTax: false,
        adjustments: [],
        taxLines: [vat(20)],
        ...input,
    };
}
function surcharge(input: Partial<V3SurchargeRow> = {}): V3SurchargeRow {
    return {
        id: nextId++,
        description: 'Packaging',
        sku: 'PACK',
        listPrice: 199,
        listPriceIncludesTax: false,
        taxLines: [vat(20)],
        ...input,
    };
}

/** The order as v3 stored it: its totals come from the v3 getters, as v3 wrote them. */
function v3Order(parts: Omit<V3OrderRows, 'order'>): V3OrderRows {
    const lines = parts.lines.map(l => new V3OrderLine(l));
    const shipping = parts.shippingLines.map(s => new V3ShippingLine(s));
    const surcharges = parts.surcharges.map(s => new V3Surcharge(s));
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    return {
        ...parts,
        order: {
            id: nextId++,
            subTotal: sum(lines.map(l => l.proratedLinePrice)) + sum(surcharges.map(s => s.price)),
            subTotalWithTax:
                sum(lines.map(l => l.proratedLinePriceWithTax)) + sum(surcharges.map(s => s.priceWithTax)),
            shipping: sum(shipping.map(s => s.discountedPrice)),
            shippingWithTax: sum(shipping.map(s => s.discountedPriceWithTax)),
        },
    };
}

const fixtures: Record<string, () => Omit<V3OrderRows, 'order'>> = {
    'net-priced line': () => ({ lines: [line()], shippingLines: [shippingLine()], surcharges: [] }),
    'gross-priced line with an odd price': () => ({
        lines: [line({ listPrice: 1999, initialListPrice: 1999, listPriceIncludesTax: true, quantity: 3 })],
        shippingLines: [shippingLine({ listPrice: 499, listPriceIncludesTax: true })],
        surcharges: [],
    }),
    'item and order promotions': () => ({
        lines: [
            line({
                quantity: 3,
                orderPlacedQuantity: 3,
                adjustments: [
                    adj(AdjustmentType.PROMOTION, -300),
                    adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -217, 'PROMOTION:order'),
                ],
            }),
            line({ listPrice: 333, adjustments: [adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -83)] }),
        ],
        shippingLines: [shippingLine({ adjustments: [adj(AdjustmentType.PROMOTION, -500)] })],
        surcharges: [],
    }),
    'partly cancelled line (placed basis for order promotions)': () => ({
        lines: [
            line({
                quantity: 1,
                orderPlacedQuantity: 3,
                adjustments: [
                    adj(AdjustmentType.PROMOTION, -100),
                    adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -301),
                ],
            }),
        ],
        shippingLines: [shippingLine()],
        surcharges: [],
    }),
    'fully cancelled line': () => ({
        lines: [
            line({ quantity: 0, orderPlacedQuantity: 2, adjustments: [adj(AdjustmentType.PROMOTION, -200)] }),
            line(),
        ],
        shippingLines: [shippingLine()],
        surcharges: [],
    }),
    'two tax lines': () => ({
        lines: [line({ listPrice: 1234, taxLines: [vat(7), vat(12.5)] })],
        shippingLines: [shippingLine({ taxLines: [vat(7), vat(12.5)] })],
        surcharges: [],
    }),
    'surcharges, net and gross': () => ({
        lines: [line()],
        shippingLines: [shippingLine()],
        surcharges: [surcharge(), surcharge({ listPrice: -333, listPriceIncludesTax: true })],
    }),
    'no shipping line, no tax': () => ({
        lines: [line({ taxLines: [] })],
        shippingLines: [],
        surcharges: [],
    }),
    'v3.9 quote': () => ({
        lines: [
            line({
                quantity: 2,
                orderPlacedQuantity: 3,
                quotedLinePrice: 2999,
                quotedQuantity: 3,
                adjustments: [adj(AdjustmentType.PROMOTION, -100)],
            }),
        ],
        shippingLines: [shippingLine()],
        surcharges: [],
    }),
    'v3.9 tax amounts': () => ({
        lines: [
            line({
                listPrice: 1001,
                quantity: 3,
                orderPlacedQuantity: 3,
                taxLines: [
                    vat(10, { amount: 150, taxBase: 3003 } as any),
                    vat(5, { amount: 151, taxBase: 3003 } as any),
                ],
            }),
        ],
        shippingLines: [shippingLine({ taxLines: [vat(20, { amount: 101, taxBase: 500 } as any)] })],
        surcharges: [],
    }),
};

describe('backfillV3Order()', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    for (const [name, build] of Object.entries(fixtures)) {
        describe(name, () => {
            let rows: V3OrderRows;
            let result: ReturnType<typeof backfillV3Order>;
            let snapshot: ReturnType<typeof backfillV3Order>['snapshot'];
            beforeAll(() => {
                rows = v3Order(build());
                result = backfillV3Order(rows);
                snapshot = result.snapshot;
            });

            it('keeps the totals v3 stored', () => {
                expect(snapshot.subTotal + snapshot.surchargeTotal).toBe(rows.order.subTotal);
                expect(snapshot.subTotalWithTax + snapshot.surchargeTotalWithTax).toBe(
                    rows.order.subTotalWithTax,
                );
                expect(snapshot.shipping).toBe(rows.order.shipping);
                expect(snapshot.shippingWithTax).toBe(rows.order.shippingWithTax);
            });

            it('gives every part the values v3 showed', () => {
                rows.lines.forEach((row, i) => {
                    const v3 = new V3OrderLine(row);
                    expect(snapshot.lines[i]).toMatchObject({
                        linePrice: v3.linePrice,
                        linePriceWithTax: v3.linePriceWithTax,
                        discountedLinePrice: v3.discountedLinePrice,
                        discountedLinePriceWithTax: v3.discountedLinePriceWithTax,
                        proratedLinePrice: v3.proratedLinePrice,
                        proratedLinePriceWithTax: v3.proratedLinePriceWithTax,
                        unitPrice: v3.unitPrice,
                        unitPriceWithTax: v3.unitPriceWithTax,
                        proratedUnitPrice: v3.proratedUnitPrice,
                        proratedUnitPriceWithTax: v3.proratedUnitPriceWithTax,
                    });
                    expect(result.lines[i].unitPriceChangeSinceAdded).toBe(v3.unitPriceChangeSinceAdded);
                });
                rows.shippingLines.forEach((row, i) => {
                    const v3 = new V3ShippingLine(row);
                    expect(snapshot.shippingLines[i].discountedPrice).toBe(v3.discountedPrice);
                    expect(snapshot.shippingLines[i].discountedPriceWithTax).toBe(v3.discountedPriceWithTax);
                });
                rows.surcharges.forEach((row, i) => {
                    const v3 = new V3Surcharge(row);
                    expect(snapshot.surcharges[i]).toMatchObject({
                        price: v3.price,
                        priceWithTax: v3.priceWithTax,
                        source: 'intent',
                    });
                });
            });

            it('breaks no invariant', () => {
                expect(result.violations).toEqual([]);
            });

            it('stores adjustments that v4 reads back as the same line totals', () => {
                rows.lines.forEach((row, i) => {
                    if (row.quantity === 0) {
                        return;
                    }
                    const stored = v4ColumnValues(result).lines[i];
                    const v4 = orderLinePriceValues(
                        new OrderLine({
                            ...row,
                            adjustments: stored.adjustments as Adjustment[],
                            taxLines: stored.taxLines as TaxLine[],
                        }),
                    );
                    expect(v4.proratedLinePrice).toBe(snapshot.lines[i].proratedLinePrice);
                    // v4 stores the tax, so the rates give the gross only when v3 had no tax amounts.
                    if (!row.taxLines?.some(t => t.amount != null)) {
                        expect(v4.proratedLinePriceWithTax).toBe(snapshot.lines[i].proratedLinePriceWithTax);
                    }
                });
            });
        });
    }

    it('keeps the tax amounts v3.9 stored', () => {
        const rows = v3Order(fixtures['v3.9 tax amounts']());
        const { snapshot } = backfillV3Order(rows);
        expect(snapshot.lines[0].taxLines.map(t => t.amount)).toEqual([150, 151]);
        expect(snapshot.shippingLines[0].taxLines.map(t => t.amount)).toEqual([101]);
    });

    it('keeps the adjustments of a fully cancelled line', () => {
        const rows = v3Order(fixtures['fully cancelled line']());
        const values = v4ColumnValues(backfillV3Order(rows));
        expect(values.lines[0].adjustments).toEqual(rows.lines[0].adjustments);
    });

    it('marks the order as backfilled and final', () => {
        const values = v4ColumnValues(backfillV3Order(v3Order(fixtures['net-priced line']())));
        expect(values.order).toMatchObject({
            pricingStatus: 'final',
            pricingMeta: { source: 'v3-backfill' },
            pricingProblems: null,
        });
    });

    it('writes every snapshot column of the order, its lines, shipping lines and surcharges', () => {
        const values = v4ColumnValues(backfillV3Order(v3Order(fixtures['surcharges, net and gross']())));
        const written: Record<string, string[]> = {
            Order: Object.keys(values.order),
            OrderLine: Object.keys(values.lines[0]),
            ShippingLine: Object.keys(values.shippingLines[0]),
            Surcharge: Object.keys(values.surcharges[0]),
        };
        const missing = V4_ORDER_PRICING_SNAPSHOT_COLUMNS.filter(
            c => written[c.entity] && !written[c.entity].includes(c.name),
        ).map(c => `${c.entity}.${c.name}`);
        expect(missing).toEqual([]);
    });
});
