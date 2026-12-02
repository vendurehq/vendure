import { Adjustment, AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { orderLinePriceValues } from '../common/order-pricing/price-arithmetic';
import { roundMoney } from '../common/round-money';
import { ensureConfigLoaded } from '../config/config-helpers';
import { OrderLine } from '../entity/order-line/order-line.entity';

import {
    backfillV3Order,
    IMPORTED_ORDER_DIFFERENCE,
    IMPORTED_SHIPPING_LINE_ID,
    V3_MIGRATION_DIFFERENCE,
    V3_MIGRATION_ROUNDING,
    V3CancellationLineRow,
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
        cancellations: [],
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
function v3Order(
    parts: Omit<V3OrderRows, 'order' | 'cancellationLines' | 'imported'> &
        Partial<Pick<V3OrderRows, 'cancellationLines' | 'imported'>>,
): V3OrderRows {
    const lines = parts.lines.map(l => new V3OrderLine(l));
    const shipping = parts.shippingLines.map(s => new V3ShippingLine(s));
    const surcharges = parts.surcharges.map(s => new V3Surcharge(s));
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    return {
        cancellationLines: [],
        imported: false,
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

type FixtureParts = Omit<V3OrderRows, 'order' | 'cancellationLines' | 'imported'> &
    Partial<Pick<V3OrderRows, 'imported'>>;

const fixtures: Record<string, () => FixtureParts> = {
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
                cancellations: [{ quantity: 2, rescaled: true, beforeModification: false }],
            }),
        ],
        shippingLines: [shippingLine()],
        surcharges: [],
    }),
    'fully cancelled line': () => ({
        lines: [
            line({
                quantity: 0,
                orderPlacedQuantity: 2,
                adjustments: [adj(AdjustmentType.PROMOTION, -200)],
                cancellations: [{ quantity: 2, rescaled: true, beforeModification: false }],
            }),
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
                cancellations: [{ quantity: 1, rescaled: true, beforeModification: false }],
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

    it('writes every snapshot column of the order, its lines, shipping lines, surcharges and cancellations', () => {
        const parts = fixtures['surcharges, net and gross']();
        parts.lines[0].quantity = 1;
        parts.lines[0].cancellations = [{ quantity: 1, rescaled: true, beforeModification: false }];
        const values = v4ColumnValues(backfillV3Order(v3Order(parts)));
        const written: Record<string, string[]> = {
            Order: Object.keys(values.order),
            OrderLine: Object.keys(values.lines[0]),
            ShippingLine: Object.keys(values.shippingLines[0]),
            Surcharge: Object.keys(values.surcharges[0]),
            CancellationLine: Object.keys(values.cancellationLines[0]),
        };
        const missing = V4_ORDER_PRICING_SNAPSHOT_COLUMNS.filter(
            c => !written[c.entity]?.includes(c.name),
        ).map(c => `${c.entity}.${c.name}`);
        expect(missing).toEqual([]);
    });
});

describe('backfillV3Order() cancellations', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    /**
     * A line placed with 3 units, an item promotion of -300 and an order promotion share of -301,
     * then partly cancelled to `quantity` before v3.9: the 3.8 rescale left the item promotion as
     * the total for the remaining units, and the order promotion share stayed on the placed basis.
     */
    function cancelledLine(quantity: number, input: Partial<V3OrderLineRow> = {}) {
        const placedAdjustments = [
            adj(AdjustmentType.PROMOTION, -300),
            adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -301),
        ];
        const placed = line({
            quantity: 3,
            orderPlacedQuantity: 3,
            adjustments: placedAdjustments,
            ...input,
        });
        const paid = new V3OrderLine(placed).proratedLinePriceWithTax;
        const row: V3OrderLineRow = {
            ...placed,
            quantity,
            cancellations: [{ quantity: 3 - quantity, rescaled: true, beforeModification: false }],
            adjustments:
                quantity > 0
                    ? [adj(AdjustmentType.PROMOTION, (-300 * quantity) / 3), placedAdjustments[1]]
                    : placedAdjustments,
        };
        return { row, paid };
    }

    function refundable(rows: V3OrderRows) {
        const result = backfillV3Order(rows);
        const cancelled = result.cancellationLines.reduce((total, c) => total + c.priceWithTax, 0);
        return { result, total: cancelled + result.snapshot.lines[0].proratedLinePriceWithTax };
    }

    it('creates a row for units cancelled before v3.9, worth what was paid for them', () => {
        const { row, paid } = cancelledLine(2);
        const { result, total } = refundable(v3Order({ lines: [row], shippingLines: [], surcharges: [] }));
        expect(result.cancellationLines).toHaveLength(1);
        expect(result.cancellationLines[0]).toMatchObject({ orderLineId: row.id, quantity: 1 });
        expect(result.estimatedCancellations).toBe(0);
        expect(result.cancellationLines[0].id).toBeUndefined();
        expect(total).toBe(paid);
    });

    it('gives a fully cancelled line one row with its whole value', () => {
        const { row, paid } = cancelledLine(0);
        const { result } = refundable(v3Order({ lines: [row], shippingLines: [], surcharges: [] }));
        expect(result.cancellationLines).toHaveLength(1);
        expect(result.cancellationLines[0].quantity).toBe(3);
        expect(result.cancellationLines[0].priceWithTax).toBe(paid);
    });

    it('gives each row parts that add up to its value', () => {
        const { row } = cancelledLine(1, {
            listPriceIncludesTax: true,
            listPrice: 1999,
            taxLines: [vat(7), vat(12)],
        });
        const [c] = backfillV3Order(
            v3Order({ lines: [row], shippingLines: [], surcharges: [] }),
        ).cancellationLines;
        const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
        expect(c.linePrice + sum(c.adjustments.map(a => a.amount))).toBe(c.price);
        expect(c.linePriceWithTax + sum(c.adjustments.map(a => a.amountWithTax))).toBe(c.priceWithTax);
        expect(sum(c.taxLines.map(t => t.amount))).toBe(c.priceWithTax - c.price);
        expect(c.charges).toEqual([]);
    });

    it('converts v3.9 rows, and puts older cancelled units in a new row before them', () => {
        const { row, paid } = cancelledLine(1);
        const rows = v3Order({ lines: [row], shippingLines: [], surcharges: [] });
        const exact = backfillV3Order(rows).cancellationLines[0];
        rows.lines[0].cancellations = [{ quantity: 1, rescaled: true, beforeModification: false }];
        rows.cancellationLines = [
            {
                id: 70,
                orderLineId: row.id,
                quantity: 1,
                price: null,
                priceWithTax: null,
                beforeModification: false,
            },
        ];
        const { result, total } = refundable(rows);
        expect(result.cancellationLines.map(c => [c.id, c.quantity])).toEqual([
            [undefined, 1],
            [70, 1],
        ]);
        // The 3.8 rescales rounded the item promotion, so the value is the lowest they allow.
        expect(result.cancellationLines[0].priceWithTax + result.cancellationLines[1].priceWithTax).toBe(
            exact.priceWithTax - 2,
        );
        expect(total).toBeLessThanOrEqual(paid);
        expect(result.estimatedCancellations).toBe(2);
        expect(result.cancellationMismatches).toBe(0);
    });

    it('keeps the stored value of a v3.9 row, and counts it when it differs from its units', () => {
        const { row } = cancelledLine(1);
        const rows = v3Order({ lines: [row], shippingLines: [], surcharges: [] });
        const exact = backfillV3Order(rows).cancellationLines[0];
        rows.lines[0].cancellations = [];
        rows.cancellationLines = [
            {
                id: 71,
                orderLineId: row.id,
                quantity: 2,
                price: exact.price,
                priceWithTax: exact.priceWithTax,
                beforeModification: false,
            },
        ];
        expect(backfillV3Order(rows).cancellationMismatches).toBe(0);
        rows.cancellationLines[0].priceWithTax = exact.priceWithTax + 1;
        const result = backfillV3Order(rows);
        expect(result.cancellationMismatches).toBe(1);
        // The stored value was refunded against, so it stays, and its parts add up to it.
        const [c] = result.cancellationLines;
        expect(c).toMatchObject({ id: 71, price: exact.price, priceWithTax: exact.priceWithTax + 1 });
        expect(c.linePriceWithTax + c.adjustments.reduce((t, a) => t + a.amountWithTax, 0)).toBe(
            c.priceWithTax,
        );
    });

    it('gives a line with no cancelled units no row', () => {
        const rows = v3Order(fixtures['net-priced line']());
        expect(backfillV3Order(rows).cancellationLines).toEqual([]);
    });
});

describe('backfillV3Order() differences and imported orders', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    function withStored(change: Partial<V3OrderRows['order']>, parts = fixtures['net-priced line']()) {
        const rows = v3Order(parts);
        Object.assign(rows.order, change);
        return rows;
    }

    function expectStoredTotals(rows: V3OrderRows) {
        const { snapshot } = backfillV3Order(rows);
        expect(snapshot.total).toBe(rows.order.subTotal + rows.order.shipping);
        expect(snapshot.totalWithTax).toBe(rows.order.subTotalWithTax + rows.order.shippingWithTax);
    }

    it('adds no surcharge when the parts add up', () => {
        const result = backfillV3Order(v3Order(fixtures['item and order promotions']()));
        expect(result.difference).toBeUndefined();
        expect(result.snapshot.surcharges).toEqual([]);
    });

    it('holds a difference of 1 per tax line as v3 migration rounding', () => {
        const rows = withStored({});
        rows.order.subTotalWithTax += 1;
        const result = backfillV3Order(rows);
        expect(result.difference).toEqual({ kind: 'rounding', price: 0, priceWithTax: 1, cause: 'lines' });
        expect(result.snapshot.surcharges[0]).toMatchObject({
            type: 'rounding',
            description: V3_MIGRATION_ROUNDING,
            price: 0,
            priceWithTax: 1,
        });
        expectStoredTotals(rows);
        expect(result.violations).toEqual([]);
    });

    it('allows more rounding on an order with more tax lines', () => {
        const rows = withStored({});
        rows.order.subTotalWithTax += 2;
        expect(backfillV3Order(rows).difference?.kind).toBe('rounding');
        const one = withStored({}, { lines: [line()], shippingLines: [], surcharges: [] });
        one.order.subTotalWithTax += 2;
        expect(backfillV3Order(one).difference?.kind).toBe('difference');
    });

    it('holds a larger difference as v3 migration difference', () => {
        const rows = withStored({});
        rows.order.subTotal += 50;
        rows.order.subTotalWithTax += 60;
        const result = backfillV3Order(rows);
        expect(result.difference).toMatchObject({ kind: 'difference', price: 50, priceWithTax: 60 });
        expect(result.snapshot.surcharges[0]).toMatchObject({
            type: 'surcharge',
            description: V3_MIGRATION_DIFFERENCE,
            taxLines: [{ taxRate: 0, amount: 10, taxBase: 50 }],
        });
        expectStoredTotals(rows);
        expect(result.violations).toEqual([]);
    });

    it('gives a new difference surcharge the values to insert it with', () => {
        const rows = withStored({});
        rows.order.subTotal += 50;
        const [created] = v4ColumnValues(backfillV3Order(rows)).surcharges;
        expect(created).toMatchObject({ id: undefined, sku: 'V3_MIGRATION_DIFFERENCE', listPrice: 50 });
        expect(created.listPriceIncludesTax).toBe(false);
        // Like a surcharge an admin or plugin adds, it has no source, so a pricing run keeps it.
        expect(created.source).toBeNull();
    });

    it('gives an imported order without a shipping line one with no method', () => {
        const rows = v3Order({ lines: [line()], shippingLines: [], surcharges: [], imported: true });
        Object.assign(rows.order, { shipping: 500, shippingWithTax: 600 });
        const result = backfillV3Order(rows);
        expect(result.imported).toBe(true);
        expect(result.importedShippingLine).toMatchObject({
            shippingLineId: IMPORTED_SHIPPING_LINE_ID,
            price: 500,
            priceWithTax: 600,
            taxLines: [{ taxRate: 20, amount: 100, taxBase: 500 }],
        });
        expect(result.snapshot.meta).toEqual({ source: 'v3-import' });
        expect(result.difference).toBeUndefined();
        expectStoredTotals(rows);
        expect(v4ColumnValues(result).shippingLines[0]).toMatchObject({
            id: IMPORTED_SHIPPING_LINE_ID,
            shippingMethodId: null,
            listPrice: 500,
            listPriceIncludesTax: false,
        });
    });

    it('holds any difference of an imported order as an imported order difference', () => {
        const rows = withStored({}, { lines: [line()], shippingLines: [], surcharges: [] });
        rows.imported = true;
        rows.order.subTotal += 1;
        const result = backfillV3Order(rows);
        expect(result.difference?.kind).toBe('imported');
        expect(result.snapshot.surcharges[0].description).toBe(IMPORTED_ORDER_DIFFERENCE);
        expectStoredTotals(rows);
    });

    it('treats a missing shipping line as a difference when the order is not imported', () => {
        const rows = v3Order({ lines: [line()], shippingLines: [], surcharges: [] });
        Object.assign(rows.order, { shipping: 500, shippingWithTax: 600 });
        rows.imported = false;
        const result = backfillV3Order(rows);
        expect(result.importedShippingLine).toBeUndefined();
        expect(result.difference).toMatchObject({ kind: 'difference', cause: 'shipping' });
        expectStoredTotals(rows);
    });
});

type Era = '3.7' | '3.8' | '3.9';

/**
 * One v3 order line through its history, stored as v3 stored it at each step. It is placed, or
 * added by a modification, and repriced by modifications, which recompute its item promotions
 * for the new quantity. A 3.7 cancellation leaves the item promotions as they were. A 3.8
 * cancellation rescales them to the new quantity, except at 0. A 3.9 cancellation does the same
 * and records a CancellationLine with the value it took off the line. The 3.8 migration rescales
 * the item promotions of a line that 3.7 partly cancelled. `paidForCancelled` is the gross that
 * the cancellations took off the line, as v3 showed it at the time.
 */
class LineHistory {
    row: V3OrderLineRow;
    cancellationLines: V3CancellationLineRow[] = [];
    paidForCancelled = 0;
    private basis = 0;
    private unrescaled = false;
    private migrated = false;

    constructor(
        input: Partial<V3OrderLineRow>,
        private promotions: (quantity: number) => Adjustment[],
        private others: Adjustment[] = [],
    ) {
        this.row = line({ ...input, cancellations: [] });
        this.row.orderPlacedQuantity = input.orderPlacedQuantity ?? this.row.quantity;
        this.reprice(this.row.quantity);
    }

    /** A modification: the line gets `quantity` units and its promotions are recomputed. */
    modify(quantity: number) {
        this.row.cancellations.forEach(c => (c.beforeModification = true));
        this.cancellationLines.forEach(c => (c.beforeModification = true));
        this.reprice(quantity);
        return this;
    }

    cancel(quantity: number, era: Era) {
        if (era !== '3.7') {
            this.migrate();
        }
        const before = this.shown();
        const remaining = this.row.quantity - quantity;
        if (era === '3.7') {
            this.unrescaled = true;
        } else if (remaining > 0) {
            this.scalePromotions(remaining, this.row.quantity);
        }
        this.row.quantity = remaining;
        const after = this.shown();
        const price = before.proratedLinePrice - after.proratedLinePrice;
        const priceWithTax = before.proratedLinePriceWithTax - after.proratedLinePriceWithTax;
        this.paidForCancelled += priceWithTax;
        if (era === '3.9') {
            this.cancellationLines.push({
                id: nextId++,
                orderLineId: this.row.id,
                quantity,
                price,
                priceWithTax,
                beforeModification: false,
            });
        } else {
            this.row.cancellations.push({ quantity, rescaled: era === '3.8', beforeModification: false });
        }
        return this;
    }

    /** The 3.8 migration, which rescales the item promotions of a line that 3.7 partly cancelled. */
    migrate() {
        const { quantity, orderPlacedQuantity } = this.row;
        if (!this.migrated && this.unrescaled && quantity > 0 && quantity < orderPlacedQuantity) {
            this.scalePromotions(quantity, this.basis);
        }
        this.migrated = true;
        return this;
    }

    /** The line as v3 showed it: before v3.8, the item promotions were read on their basis. */
    private shown() {
        const { quantity } = this.row;
        return new V3OrderLine({
            ...this.row,
            adjustments: (this.row.adjustments ?? []).map(a =>
                a.type === AdjustmentType.PROMOTION && quantity > 0 && this.basis !== quantity
                    ? { ...a, amount: roundMoney((a.amount * quantity) / this.basis) }
                    : a,
            ),
        });
    }

    private reprice(quantity: number) {
        this.row.quantity = quantity;
        this.row.adjustments = [...this.promotions(quantity), ...this.others];
        this.basis = quantity;
        this.unrescaled = false;
    }

    private scalePromotions(to: number, from: number) {
        this.row.adjustments = (this.row.adjustments ?? []).map(a =>
            a.type === AdjustmentType.PROMOTION ? { ...a, amount: roundMoney((a.amount * to) / from) } : a,
        );
        this.basis = to;
    }
}

/** The order of some line histories, on a database that the 3.8 migration has run on. */
function historyOrder(...histories: LineHistory[]): V3OrderRows {
    histories.forEach(h => h.migrate());
    return v3Order({
        lines: histories.map(h => h.row),
        shippingLines: [],
        surcharges: [],
        cancellationLines: histories.flatMap(h => h.cancellationLines),
    });
}

const perUnit = (amount: number) => (quantity: number) => [adj(AdjustmentType.PROMOTION, amount * quantity)];
const flat = (amount: number) => () => [adj(AdjustmentType.PROMOTION, amount)];
const grossLine: Partial<V3OrderLineRow> = {
    listPrice: 1999,
    initialListPrice: 1999,
    listPriceIncludesTax: true,
    taxLines: [vat(7), vat(12)],
};

describe('backfillV3Order() cancellation histories', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    /**
     * Each history, whether the stored rows give exactly what was paid for its cancelled units,
     * and the number of CancellationLine rows. When they don't (a v3.8 rescale rounded the item
     * promotion, or the units were cancelled before a modification), the rows are counted and
     * the refund is less.
     */
    const histories: Record<string, { build: () => LineHistory; exact: boolean; rows: number }> = {
        '3.8: partial, then full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.8').cancel(2, '3.8'),
            exact: true,
            rows: 1,
        },
        '3.7: partial, then full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.7').cancel(2, '3.7'),
            exact: true,
            rows: 1,
        },
        '3.7 partial cancellation, 3.8 migration, 3.8 full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.7').cancel(2, '3.8'),
            exact: true,
            rows: 1,
        },
        '3.7 partial cancellation, rescaled by the 3.8 migration': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.7'),
            exact: true,
            rows: 1,
        },
        'line added by a modification, then a 3.9 cancellation': {
            build: () =>
                new LineHistory({ quantity: 0, orderPlacedQuantity: 0 }, perUnit(-100))
                    .modify(1)
                    .cancel(1, '3.9'),
            exact: true,
            rows: 1,
        },
        'line added by a modification, then a 3.8 cancellation': {
            build: () =>
                new LineHistory({ quantity: 0, orderPlacedQuantity: 0 }, perUnit(-100))
                    .modify(2)
                    .cancel(1, '3.8'),
            exact: false,
            rows: 1,
        },
        'modification raises 2 to 5, then a 3.9 cancellation of 1': {
            build: () => new LineHistory({ quantity: 2 }, perUnit(-100)).modify(5).cancel(1, '3.9'),
            exact: true,
            rows: 1,
        },
        'modification raises 2 to 5, then a 3.8 cancellation of 2': {
            build: () => new LineHistory({ quantity: 2 }, perUnit(-100)).modify(5).cancel(2, '3.8'),
            exact: true,
            rows: 1,
        },
        'modification lowers 3 to 1, no cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).modify(1),
            exact: true,
            rows: 0,
        },
        'modification lowers 3 to 2, then a 3.8 full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).modify(2).cancel(2, '3.8'),
            exact: true,
            rows: 1,
        },
        'gross-priced, two tax lines, cancelled over three 3.9 rows': {
            build: () =>
                new LineHistory({ ...grossLine, quantity: 3 }, flat(-301), [
                    adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -199, 'PROMOTION:order'),
                ])
                    .cancel(1, '3.9')
                    .cancel(1, '3.9')
                    .cancel(1, '3.9'),
            exact: true,
            rows: 3,
        },
        'gross-priced, two tax lines, cancelled by 3.8, 3.8, then 3.9': {
            build: () =>
                new LineHistory({ ...grossLine, quantity: 3 }, flat(-301), [
                    adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -199, 'PROMOTION:order'),
                ])
                    .cancel(1, '3.8')
                    .cancel(1, '3.8')
                    .cancel(1, '3.9'),
            exact: false,
            rows: 2,
        },
        'gross-priced, 3.8 rescale rounds the item promotion': {
            build: () =>
                new LineHistory({ ...grossLine, taxLines: [vat(20)], quantity: 3 }, flat(-100), [
                    adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -457, 'PROMOTION:order'),
                ]).cancel(2, '3.8'),
            exact: false,
            rows: 1,
        },
        '3.8 cancellation, then a 3.9 cancellation': {
            build: () => new LineHistory({ quantity: 5 }, perUnit(-77)).cancel(1, '3.8').cancel(2, '3.9'),
            exact: false,
            rows: 2,
        },
        '3.8 cancellation, a modification, then a 3.9 cancellation': {
            build: () =>
                new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.8').modify(4).cancel(1, '3.9'),
            exact: false,
            rows: 2,
        },
    };

    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

    for (const [name, { build, exact, rows: rowCount }] of Object.entries(histories)) {
        describe(name, () => {
            let history: LineHistory;
            let rows: V3OrderRows;
            let result: ReturnType<typeof backfillV3Order>;
            beforeAll(() => {
                history = build();
                rows = historyOrder(history);
                result = backfillV3Order(rows);
            });

            it('gives a row to the cancelled units only', () => {
                const cancelled =
                    sum(history.row.cancellations.map(c => c.quantity)) +
                    sum(history.cancellationLines.map(c => c.quantity));
                expect(result.cancellationLines).toHaveLength(rowCount);
                expect(sum(result.cancellationLines.map(c => c.quantity))).toBe(cancelled);
            });

            it('gives each row values that are not negative and add up', () => {
                for (const c of result.cancellationLines) {
                    expect(c.price).toBeGreaterThanOrEqual(0);
                    expect(c.priceWithTax).toBeGreaterThanOrEqual(0);
                    expect(c.linePrice + sum(c.adjustments.map(a => a.amount))).toBe(c.price);
                    expect(c.linePriceWithTax + sum(c.adjustments.map(a => a.amountWithTax))).toBe(
                        c.priceWithTax,
                    );
                    expect(sum(c.taxLines.map(t => t.amount))).toBe(c.priceWithTax - c.price);
                }
                expect(result.violations).toEqual([]);
            });

            it('keeps the totals v3 stored', () => {
                expect(result.snapshot.subTotal).toBe(rows.order.subTotal);
                expect(result.snapshot.subTotalWithTax).toBe(rows.order.subTotalWithTax);
            });

            it(`refunds ${exact ? 'exactly' : 'no more than'} what was paid for the cancelled units`, () => {
                const refund = sum(result.cancellationLines.map(c => c.priceWithTax));
                const reported = result.estimatedCancellations + result.unvaluedCancellations;
                expect(reported > 0).toBe(!exact);
                if (exact) {
                    expect(refund).toBe(history.paidForCancelled);
                } else {
                    expect(refund).toBeLessThanOrEqual(history.paidForCancelled);
                }
            });

            it('keeps the stored values of the v3.9 rows', () => {
                for (const stored of history.cancellationLines) {
                    expect(result.cancellationLines.find(c => c.id === stored.id)).toMatchObject({
                        quantity: stored.quantity,
                        price: stored.price,
                        priceWithTax: stored.priceWithTax,
                    });
                }
            });
        });
    }

    it('puts the rows of units cancelled before v3.9 before the v3.9 rows', () => {
        const history = histories['3.8 cancellation, then a 3.9 cancellation'].build();
        const result = backfillV3Order(historyOrder(history));
        expect(result.cancellationLines.map(c => c.id)).toEqual([undefined, history.cancellationLines[0].id]);
    });

    it('gives units cancelled before a modification no value, and counts them', () => {
        const history = histories['3.8 cancellation, a modification, then a 3.9 cancellation'].build();
        const result = backfillV3Order(historyOrder(history));
        expect(result.cancellationLines[0]).toMatchObject({ quantity: 1, price: 0, priceWithTax: 0 });
        expect(result.unvaluedCancellations).toBe(1);
    });

    it('gives a new row the time of its first cancellation', () => {
        const history = new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.8').cancel(1, '3.8');
        history.row.cancellations[0].cancelledAt = new Date('2025-01-02T00:00:00Z');
        history.row.cancellations[1].cancelledAt = new Date('2025-01-03T00:00:00Z');
        const [created] = backfillV3Order(historyOrder(history)).cancellationLines;
        expect(created.createdAt).toEqual(new Date('2025-01-02T00:00:00Z'));
    });

    it('gives the units cancelled before v3.9 no more than is left when a v3.9 row holds more', () => {
        const history = histories['3.8 cancellation, then a 3.9 cancellation'].build();
        history.cancellationLines[0].price = 100000;
        history.cancellationLines[0].priceWithTax = 120000;
        const result = backfillV3Order(historyOrder(history));
        expect(result.cancellationLines[0]).toMatchObject({ price: 0, priceWithTax: 0 });
        // The v3.9 row differs from its units, and the older units would be worth less than 0.
        expect(result.cancellationMismatches).toBe(2);
    });
});
