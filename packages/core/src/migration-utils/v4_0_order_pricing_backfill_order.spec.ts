import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { roundMoney } from '../common/round-money';
import { StoredTaxLine } from '../common/tax-utils';
import { ensureConfigLoaded } from '../config/config-helpers';
import { OrderLine } from '../entity/order-line/order-line.entity';
import { orderLinePriceValues } from '../service/helpers/order-pricing/arithmetic/price-arithmetic';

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
    v3ShippingLinePrice,
    v4ColumnValues,
    v4DetachedShippingLineValues,
} from './v4_0_order_pricing_backfill_order';
import { V4_ORDER_PRICING_SNAPSHOT_COLUMNS } from './v4_0_order_pricing_snapshot_columns';
import { V3OrderLine, V3ShippingLine, V3Surcharge } from './v4_0_order_pricing_v3_arithmetic';

const adj = (type: AdjustmentType, amount: number, source = `PROMOTION:${type}`): Adjustment => ({
    adjustmentSource: source,
    type,
    description: type,
    amount,
});
const vat = (taxRate: number, extra: Partial<StoredTaxLine> = {}): StoredTaxLine => ({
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

type OptionalPart = 'cancellationLines' | 'imported' | 'placed' | 'modified' | 'v38MigrationRan';

/** The order as v3 stored it: its totals come from the v3 getters, as v3 wrote them. */
function v3Order(
    parts: Omit<V3OrderRows, 'order' | OptionalPart> & Partial<Pick<V3OrderRows, OptionalPart>>,
): V3OrderRows {
    const lines = parts.lines.map(l => new V3OrderLine(l));
    const shipping = parts.shippingLines.map(s => new V3ShippingLine(s));
    const surcharges = parts.surcharges.map(s => new V3Surcharge(s));
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    return {
        cancellationLines: [],
        imported: false,
        placed: true,
        modified: false,
        v38MigrationRan: true,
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

type FixtureParts = Omit<V3OrderRows, 'order' | OptionalPart> & Partial<Pick<V3OrderRows, OptionalPart>>;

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
                taxLines: [vat(10, { amount: 150, taxBase: 3003 }), vat(5, { amount: 151, taxBase: 3003 })],
            }),
        ],
        shippingLines: [shippingLine({ taxLines: [vat(20, { amount: 101, taxBase: 500 })] })],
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
                            taxLines: stored.taxLines as StoredTaxLine[],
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

    // An open cart with a stale stored total: v3 would have recalculated it on the next change.
    it('gives an order that was not placed no difference surcharge, and totals that are its parts', () => {
        const rows = withStored({});
        rows.placed = false;
        rows.order.subTotal += 50;
        rows.order.subTotalWithTax += 60;
        const result = backfillV3Order(rows);
        expect(result.difference).toBeUndefined();
        expect(result.repricedCart).toMatchObject({ kind: 'difference', price: 50, priceWithTax: 60 });
        expect(result.snapshot.surcharges).toEqual([]);
        const { snapshot } = result;
        expect(snapshot.subTotal).toBe(rows.order.subTotal - 50);
        expect(snapshot.total).toBe(snapshot.subTotal + snapshot.shipping);
        expect(snapshot.totalWithTax).toBe(snapshot.subTotalWithTax + snapshot.shippingWithTax);
        expect(result.violations).toEqual([]);
        expect(v4ColumnValues(result).surcharges).toEqual([]);
    });

    it('gives a cart with a rounding difference no surcharge either', () => {
        const rows = withStored({});
        rows.placed = false;
        rows.order.subTotal += 1;
        const result = backfillV3Order(rows);
        expect(result.difference).toBeUndefined();
        expect(result.repricedCart?.kind).toBe('rounding');
        expect(result.snapshot.surcharges).toEqual([]);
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
 * One v3 order line through its history, stored as v3 stored it at each step, with v3's own
 * expressions. It is placed, or added by a modification, and repriced by modifications, which
 * recompute its item promotions for the new quantity. A 3.7 cancellation leaves the item
 * promotions as they were. A 3.8 cancellation rescales them in proportion to the new quantity,
 * except at 0. A 3.9 cancellation does the same and records a CancellationLine with the
 * value the 3.9 getters say it took off the line. `migrate()` is the v3.8 migration
 * `rescaleOrderLinePromotionAdjustments`, with the basis of its `getStoredQuantityBasis`.
 */
class LineHistory {
    row: V3OrderLineRow;
    cancellationLines: V3CancellationLineRow[] = [];
    modified = false;
    /** Whether the last write to the line was a 3.7 cancellation, so 3.7 computed the totals. */
    storedBy37 = false;
    private cancelledAfterModification = 0;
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
        this.modified = true;
        this.cancelledAfterModification = 0;
        this.reprice(quantity);
        return this;
    }

    cancel(quantity: number, era: Era) {
        if (era !== '3.7') {
            this.migrate();
        }
        const before = new V3OrderLine(this.row);
        const newQuantity = this.row.quantity - quantity;
        if (era !== '3.7' && 0 < newQuantity) {
            const scaleFactor = newQuantity / this.row.quantity;
            this.scalePromotions(amount => roundMoney(amount * scaleFactor));
        }
        this.row.quantity = newQuantity;
        this.cancelledAfterModification += quantity;
        this.storedBy37 = era === '3.7';
        const after = new V3OrderLine(this.row);
        if (era === '3.9') {
            this.cancellationLines.push({
                id: nextId++,
                orderLineId: this.row.id,
                quantity,
                price: before.proratedLinePrice - after.proratedLinePrice,
                priceWithTax: before.proratedLinePriceWithTax - after.proratedLinePriceWithTax,
                beforeModification: false,
            });
        } else {
            this.row.cancellations.push({ quantity, rescaled: era === '3.8', beforeModification: false });
        }
        return this;
    }

    /** A database the v3.8 migration never runs on. */
    withoutMigration() {
        this.migrated = true;
        return this;
    }

    /**
     * The line as the 3.7 getters showed it: they divided an item promotion by the larger of the
     * placed and the current quantity.
     */
    shownBy37() {
        const { quantity, orderPlacedQuantity } = this.row;
        const basis = Math.max(orderPlacedQuantity, quantity);
        return new V3OrderLine({
            ...this.row,
            adjustments: (this.row.adjustments ?? []).map(a =>
                a.type === AdjustmentType.PROMOTION && basis > 0
                    ? { ...a, amount: (a.amount / basis) * quantity }
                    : a,
            ),
        });
    }

    /** The v3.8 migration. It runs once, when the database is upgraded to v3.8. */
    migrate() {
        const { quantity, orderPlacedQuantity } = this.row;
        if (!this.migrated && quantity < orderPlacedQuantity && quantity > 0 && orderPlacedQuantity > 0) {
            const basis = !this.modified
                ? orderPlacedQuantity
                : this.cancelledAfterModification > 0
                  ? quantity + this.cancelledAfterModification
                  : undefined;
            if (basis && basis !== quantity) {
                const scaleFactor = quantity / basis;
                this.scalePromotions(amount => Math.round(amount * scaleFactor));
            }
        }
        this.migrated = true;
        return this;
    }

    private reprice(quantity: number) {
        this.storedBy37 = false;
        this.row.quantity = quantity;
        this.row.adjustments = [...this.promotions(quantity), ...this.others];
    }

    private scalePromotions(scale: (amount: number) => number) {
        this.row.adjustments = (this.row.adjustments ?? []).map(a =>
            a.type === AdjustmentType.PROMOTION ? { ...a, amount: scale(a.amount) } : a,
        );
    }
}

/**
 * The order of a line history, on a database that the v3.8 migration has run on, or not. Its
 * totals are what the last write computed: the 3.7 getters after a 3.7 cancellation.
 */
function historyOrder(history: LineHistory, v38MigrationRan = true): V3OrderRows {
    if (v38MigrationRan) {
        history.migrate();
    }
    const rows = v3Order({
        lines: [history.row],
        shippingLines: [],
        surcharges: [],
        cancellationLines: history.cancellationLines,
        modified: history.modified,
        v38MigrationRan,
    });
    if (history.storedBy37 && !v38MigrationRan) {
        const shown = history.shownBy37();
        rows.order.subTotal = shown.proratedLinePrice;
        rows.order.subTotalWithTax = shown.proratedLinePriceWithTax;
    }
    return rows;
}

const perUnit = (amount: number) => (quantity: number) => [adj(AdjustmentType.PROMOTION, amount * quantity)];
const flat = (amount: number) => () => [adj(AdjustmentType.PROMOTION, amount)];
const grossLine: Partial<V3OrderLineRow> = {
    listPrice: 1999,
    initialListPrice: 1999,
    listPriceIncludesTax: true,
    taxLines: [vat(7), vat(12)],
};
const orderShare = (amount: number) => [
    adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, amount, 'PROMOTION:order'),
];

interface HistoryCase {
    build: () => LineHistory;
    /** The CancellationLine rows the backfill gives the line. */
    rows: number;
    /** The gross that refunding every cancelled unit gives back. */
    refund: number;
    /** The gross the customer paid for the cancelled units, when it differs from `refund`. */
    paid?: number;
    /** Rows counted as estimated (a rounded rescale) or unvalued (before a modification). */
    estimated?: number;
    unvalued?: number;
    /** Lines whose v3.8 migration the backfill did from an estimated amount. */
    estimatedMigration?: number;
    v38MigrationRan?: boolean;
    /** Whether the parts don't give the v3 stored totals, so a difference surcharge holds the rest. */
    difference?: boolean;
}

describe('backfillV3Order() cancellation histories', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    // VAT is 20% and the list price 1000 net unless stated. A net promotion of -100 a unit on a
    // line of 1000 makes each unit 900 net, 1080 gross.
    const histories: Record<string, HistoryCase> = {
        '3.8: partial, then full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.8').cancel(2, '3.8'),
            rows: 1,
            refund: 3240,
        },
        '3.7: partial, then full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.7').cancel(2, '3.7'),
            rows: 1,
            refund: 3240,
        },
        '3.7 partial cancellation, 3.8 migration, 3.8 full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.7').cancel(2, '3.8'),
            rows: 1,
            refund: 3240,
        },
        '3.7 partial cancellation, rescaled by the 3.8 migration': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.7'),
            rows: 1,
            refund: 1080,
        },
        '3.7 partial cancellation, on a database the 3.8 migration did not run on': {
            // The promotion is still -300, for the 3 placed units, and 3.7 showed -200 for the 2
            // left (1800 net). The backfill rescales it to -200, as the migration would have.
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).withoutMigration().cancel(1, '3.7'),
            rows: 1,
            refund: 1080,
            v38MigrationRan: false,
        },
        '3.7 then 3.8 cancellation, on a database the 3.8 migration did not run on': {
            // 3.8 rescaled the unmigrated -300 by 1/2 to -150 for the 1 unit left. -301 also gives
            // -150, so the backfill takes it, migrates it to -201 for 2 units and rescales that to
            // -100 (-100.5 rounds up). Undoing those again gives -302 for 3 units: 2698 net,
            // 3238 gross, less the 1080 left. 3.8 stored 850 net for the line, so the 50 is held
            // as a difference.
            build: () =>
                new LineHistory({ quantity: 3 }, perUnit(-100))
                    .withoutMigration()
                    .cancel(1, '3.7')
                    .cancel(1, '3.8'),
            rows: 1,
            refund: 2158,
            paid: 2160,
            estimated: 1,
            estimatedMigration: 1,
            v38MigrationRan: false,
            difference: true,
        },
        'modified order, 3.7 cancellation, on a database the 3.8 migration did not run on': {
            // Placed 4, modified to 3 (-300), then 3.7 cancelled 1. The migration's basis for a
            // modified order is 3, so the backfill rescales -300 to -200 for the 2 left. 3.7
            // showed -300 / 4 x 2 = -150, so 1850 net is stored and the 50 is held as a difference.
            build: () =>
                new LineHistory({ quantity: 4 }, perUnit(-100)).withoutMigration().modify(3).cancel(1, '3.7'),
            rows: 1,
            refund: 1080,
            v38MigrationRan: false,
            difference: true,
        },
        'line added by a modification, then a 3.9 cancellation': {
            build: () =>
                new LineHistory({ quantity: 0, orderPlacedQuantity: 0 }, perUnit(-100))
                    .modify(1)
                    .cancel(1, '3.9'),
            rows: 1,
            refund: 1080,
        },
        'line added by a modification, then a 3.8 cancellation': {
            // -200 for 2 units, rescaled to -100. -201 also rescales to -100 (-100.5 rounds up),
            // so the units are valued at the larger discount: 1800 - 201 = 1599 net for 2.
            build: () =>
                new LineHistory({ quantity: 0, orderPlacedQuantity: 0 }, perUnit(-100))
                    .modify(2)
                    .cancel(1, '3.8'),
            rows: 1,
            refund: 1079,
            paid: 1080,
            estimated: 1,
        },
        'modification raises 2 to 5, then a 3.9 cancellation of 1': {
            build: () => new LineHistory({ quantity: 2 }, perUnit(-100)).modify(5).cancel(1, '3.9'),
            rows: 1,
            refund: 1080,
        },
        'modification raises 2 to 5, then a 3.8 cancellation of 2': {
            // -500 rescaled by 3/5 is -300, which only -500 gives.
            build: () => new LineHistory({ quantity: 2 }, perUnit(-100)).modify(5).cancel(2, '3.8'),
            rows: 1,
            refund: 2160,
        },
        'modification lowers 3 to 1, no cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).modify(1),
            rows: 0,
            refund: 0,
        },
        'modification lowers 3 to 2, then a 3.8 full cancellation': {
            build: () => new LineHistory({ quantity: 3 }, perUnit(-100)).modify(2).cancel(2, '3.8'),
            rows: 1,
            refund: 2160,
        },
        '3.8 rescale with a tie: -1746 for 12 units, cancel 5': {
            // v3 rescales -1746 by (7 / 12) to -1019: -1018.5000000000001 rounds down. The
            // amounts that give -1019 are -1747 and -1746, so the larger discount is taken. The
            // 5 units are worth 12304 - 7177 = 5127 gross (10253 and 5981 net), against 5128 paid.
            build: () => new LineHistory({ quantity: 12 }, flat(-1746)).cancel(5, '3.8'),
            rows: 1,
            refund: 5127,
            paid: 5128,
            estimated: 1,
        },
        'gross-priced, two tax lines, cancelled over three 3.9 rows': {
            build: () =>
                new LineHistory({ ...grossLine, quantity: 3 }, flat(-301), orderShare(-199))
                    .cancel(1, '3.9')
                    .cancel(1, '3.9')
                    .cancel(1, '3.9'),
            rows: 3,
            // 3 x 1999 - 301 - 199
            refund: 5497,
        },
        'gross-priced, two tax lines, cancelled by 3.8, 3.8, then 3.9': {
            // -301 is rescaled to -201, then -101. -302 gives the same, so it is taken: one cent
            // less than the 5497 paid. The 3.9 row keeps its value, so only the older row is
            // an estimate.
            build: () =>
                new LineHistory({ ...grossLine, quantity: 3 }, flat(-301), orderShare(-199))
                    .cancel(1, '3.8')
                    .cancel(1, '3.8')
                    .cancel(1, '3.9'),
            rows: 2,
            refund: 5496,
            paid: 5497,
            estimated: 1,
        },
        'gross-priced, 3.8 rescale rounds the item promotion': {
            // -100 for 3 units is rescaled to -33. -100 is the lowest amount that gives -33, so the
            // refund is exactly the 3 x 1999 - 100 - 457 = 5440 paid, less the 1814 left.
            build: () =>
                new LineHistory(
                    { ...grossLine, taxLines: [vat(20)], quantity: 3 },
                    flat(-100),
                    orderShare(-457),
                ).cancel(2, '3.8'),
            rows: 1,
            refund: 3626,
            estimated: 1,
        },
        '3.8 cancellation, then a 3.9 cancellation': {
            // -385 for 5 units is rescaled to -308, then -154 at the 3.9 cancellation. The 3.9 row
            // keeps its value; -386 also gives -308, so the older unit is worth 1 cent less.
            build: () => new LineHistory({ quantity: 5 }, perUnit(-77)).cancel(1, '3.8').cancel(2, '3.9'),
            rows: 2,
            refund: 3322,
            paid: 3323,
            estimated: 1,
        },
        '3.8 cancellation, a modification, then a 3.9 cancellation': {
            build: () =>
                new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.8').modify(4).cancel(1, '3.9'),
            rows: 2,
            refund: 1080,
            paid: 2160,
            unvalued: 1,
        },
    };

    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

    for (const [name, history] of Object.entries(histories)) {
        describe(name, () => {
            let lineHistory: LineHistory;
            let rows: V3OrderRows;
            let result: ReturnType<typeof backfillV3Order>;
            beforeAll(() => {
                lineHistory = history.build();
                rows = historyOrder(lineHistory, history.v38MigrationRan);
                result = backfillV3Order(rows);
            });

            it('gives a row to the cancelled units only', () => {
                const cancelled =
                    sum(lineHistory.row.cancellations.map(c => c.quantity)) +
                    sum(lineHistory.cancellationLines.map(c => c.quantity));
                expect(result.cancellationLines).toHaveLength(history.rows);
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
                const { snapshot } = result;
                expect(snapshot.subTotal + snapshot.surchargeTotal).toBe(rows.order.subTotal);
                expect(snapshot.subTotalWithTax + snapshot.surchargeTotalWithTax).toBe(
                    rows.order.subTotalWithTax,
                );
                expect(result.difference?.kind).toBe(history.difference ? 'difference' : undefined);
            });

            it('refunds what was paid for the cancelled units, or less when it is not stored', () => {
                const refund = sum(result.cancellationLines.map(c => c.priceWithTax));
                expect(refund).toBe(history.refund);
                expect(refund).toBeLessThanOrEqual(history.paid ?? history.refund);
                expect(result.estimatedCancellations).toBe(history.estimated ?? 0);
                expect(result.unvaluedCancellations).toBe(history.unvalued ?? 0);
                expect(result.estimatedMigrationLines).toBe(history.estimatedMigration ?? 0);
            });

            it('keeps the stored values of the v3.9 rows', () => {
                for (const stored of lineHistory.cancellationLines) {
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

    it('gives units cancelled before a modification no value', () => {
        const history = histories['3.8 cancellation, a modification, then a 3.9 cancellation'].build();
        const result = backfillV3Order(historyOrder(history));
        expect(result.cancellationLines[0]).toMatchObject({ quantity: 1, price: 0, priceWithTax: 0 });
    });

    it('gives a new row the time of its first cancellation', () => {
        const history = new LineHistory({ quantity: 3 }, perUnit(-100)).cancel(1, '3.8').cancel(1, '3.8');
        history.row.cancellations[0].cancelledAt = new Date('2025-01-02T00:00:00Z');
        history.row.cancellations[1].cancelledAt = new Date('2025-01-03T00:00:00Z');
        const [created] = backfillV3Order(historyOrder(history)).cancellationLines;
        expect(created.createdAt).toEqual(new Date('2025-01-02T00:00:00Z'));
    });

    it('gives the units cancelled before v3.9 0 when a v3.9 row holds more than is left', () => {
        const history = histories['3.8 cancellation, then a 3.9 cancellation'].build();
        history.cancellationLines[0].price = 100000;
        history.cancellationLines[0].priceWithTax = 120000;
        const result = backfillV3Order(historyOrder(history));
        expect(result.cancellationLines[0]).toMatchObject({ price: 0, priceWithTax: 0 });
        expect(result.cancellationMismatches).toBe(1);
        expect(result.clampedCancellations).toBe(1);
    });

    it('uses the quantity basis the v3.8 migration was given for an ambiguous line', () => {
        // Placed 6, then a modification to 4 (-400) and a 3.7 cancellation of 1 at the same
        // time. The migration was told the basis is 4, and rescaled -400 to -300. With the placed
        // basis of 6, -300 would undo to -601.
        const row = line({
            quantity: 3,
            orderPlacedQuantity: 6,
            adjustments: [adj(AdjustmentType.PROMOTION, -300)],
            cancellations: [{ quantity: 1, rescaled: false, beforeModification: false }],
        });
        const refund = (input: V3OrderLineRow) =>
            backfillV3Order(v3Order({ lines: [input], shippingLines: [], surcharges: [] }))
                .cancellationLines[0].priceWithTax;
        expect(refund({ ...row, v38MigrationBasis: 4 })).toBe(1080);
        expect(refund(row)).toBe(839);
    });
});

describe('v4DetachedShippingLineValues()', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it.each([
        ['a net list price', false],
        ['a gross list price', true],
    ])('gives a discounted line with %s the values v3 showed', (_, listPriceIncludesTax) => {
        const row = shippingLine({
            listPrice: 1299,
            listPriceIncludesTax,
            adjustments: [
                adj(AdjustmentType.PROMOTION, -250, 'PROMOTION:1'),
                adj(AdjustmentType.PROMOTION, -133, 'PROMOTION:2'),
            ],
        });
        const v3 = new V3ShippingLine(row);
        const priced = v3ShippingLinePrice(row);

        expect(v4DetachedShippingLineValues(row)).toEqual({
            id: row.id,
            price: priced.price,
            priceWithTax: v3.priceWithTax,
            discountedPrice: v3.discountedPrice,
            discountedPriceWithTax: v3.discountedPriceWithTax,
            adjustments: priced.discounts,
            taxLines: priced.taxLines,
        });
        expect(v3.discountedPrice).toBeLessThan(roundMoney(v3.price));
    });
});
