import { Adjustment, AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { PricedAdjustment, SnapshotTaxLine } from '../common/order-pricing/order-price-snapshot-types';
import { roundMoney } from '../common/round-money';
import { hasTaxAmounts, sumTaxAmounts, withoutTaxAmounts } from '../common/tax-utils';
import { splitTax } from '../config/order/default-order-pricing-strategy';
import {
    OrderLinePriceResult,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from '../config/order/order-pricing-strategy';
import { CancellationValue } from '../service/helpers/order-pricing/order-cancellation';
import {
    assembleOrderPriceSnapshot,
    OrderPriceSnapshot,
    validateOrderPriceSnapshot,
} from '../service/helpers/order-pricing/order-price-snapshot';

import { V3OrderLine, V3ShippingLine, V3Surcharge } from './v4_0_order_pricing_v3_arithmetic';

// The per-order part of the v4 order pricing backfill (OSS-1833). It reads the stored rows of one
// v3 order and returns its v4 snapshot, with the v3 arithmetic and no OrderPricingStrategy, so
// every value is what v3 showed for the order. It has no database access, so the pre-v4 upgrade
// plugin (OSS-1836) can run the same arithmetic on a 3.x database.

/**
 * The stored v3 values of an Order that the backfill reads.
 */
export interface V3OrderRow {
    id: ID;
    /** v3's stored `subTotal`, which includes the surcharges. */
    subTotal: number;
    subTotalWithTax: number;
    shipping: number;
    shippingWithTax: number;
}

/**
 * The stored v3 values of an OrderLine that the backfill reads. `quotedLinePrice` and
 * `quotedQuantity` exist from v3.9 and are `null` before.
 */
export interface V3OrderLineRow {
    id: ID;
    listPrice: number;
    listPriceIncludesTax: boolean;
    initialListPrice: number;
    quantity: number;
    orderPlacedQuantity: number;
    adjustments: Adjustment[] | null;
    taxLines: TaxLine[] | null;
    quotedLinePrice?: number | null;
    quotedQuantity?: number | null;
}

/**
 * The stored v3 values of a ShippingLine that the backfill reads.
 */
export interface V3ShippingLineRow {
    id: ID;
    listPrice: number;
    listPriceIncludesTax: boolean;
    adjustments: Adjustment[] | null;
    taxLines: TaxLine[] | null;
}

/**
 * The stored v3 values of a Surcharge that the backfill reads.
 */
export interface V3SurchargeRow {
    id: ID;
    description: string;
    sku: string;
    listPrice: number;
    listPriceIncludesTax: boolean;
    taxLines: TaxLine[] | null;
}

/**
 * A v3.9 `CancellationLine`: its quantity and, when v3.9 wrote them, its net and gross. Before
 * v3.9 a cancellation has no row.
 */
export interface V3CancellationLineRow {
    id: ID;
    orderLineId: ID;
    quantity: number;
    price: number | null;
    priceWithTax: number | null;
}

/**
 * The stored rows of one v3 Order.
 */
export interface V3OrderRows {
    order: V3OrderRow;
    lines: V3OrderLineRow[];
    shippingLines: V3ShippingLineRow[];
    surcharges: V3SurchargeRow[];
    /** The v3.9 `CancellationLine` rows of the order's lines. Empty before v3.9. */
    cancellationLines: V3CancellationLineRow[];
    /**
     * Whether the order was imported from another platform. Without it, an order with a stored
     * `shipping` and no shipping line counts as imported.
     */
    imported?: boolean;
}

/**
 * The kind of the surcharge that holds a difference between the parts of a v3 Order and its
 * stored totals:
 *
 * - `rounding`: "v3 migration rounding", up to 1 minor unit per tax line
 * - `difference`: "v3 migration difference", a larger difference on an Order that wasn't imported
 * - `imported`: "Imported order difference", any difference on an imported Order
 */
export type V3BackfillDifferenceKind = 'rounding' | 'difference' | 'imported';

/**
 * A difference between the parts of a v3 Order and its stored totals. The backfill adds it to
 * the Order as a surcharge, so the totals stay as they were paid.
 */
export interface V3BackfillDifference {
    kind: V3BackfillDifferenceKind;
    price: number;
    priceWithTax: number;
    /** Which stored totals differ: the lines with the surcharges, the shipping, or both. */
    cause: 'lines' | 'shipping' | 'both';
}

/**
 * The values of a `CancellationLine` after the backfill. A row without an `id` is new: it holds
 * cancelled units that have no row, because they were cancelled before v3.9. It is older than
 * the line's other rows.
 */
export interface V4CancellationLineBackfill extends CancellationValue {
    id?: ID;
}

/**
 * The values of an OrderLine that v4 stores and the {@link OrderPriceSnapshot} doesn't hold.
 */
export interface V4OrderLineBackfill {
    orderLineId: ID;
    unitPriceChangeSinceAdded: number;
    unitPriceWithTaxChangeSinceAdded: number;
    /**
     * The `adjustments` to store. A fully cancelled line keeps its v3 adjustments, the record of
     * the discount that had applied, as a pricing run does.
     */
    adjustments: Adjustment[] | PricedAdjustment[];
}

/**
 * The v4 values of one v3 Order.
 */
export interface V4OrderBackfill {
    snapshot: OrderPriceSnapshot;
    lines: V4OrderLineBackfill[];
    cancellationLines: V4CancellationLineBackfill[];
    /**
     * The v3.9 `CancellationLine` rows whose stored net or gross differs from the value of the
     * cancelled units. They get the value of the units.
     */
    cancellationMismatches: number;
    imported: boolean;
    /**
     * The shipping line to create for an imported Order that has none, from its stored `shipping`
     * and `shippingWithTax`. It has no ShippingMethod, and it is in the snapshot with the ID
     * `'imported'`.
     */
    importedShippingLine?: ShippingLinePriceResult;
    /** The difference from v3's stored totals, which the snapshot holds as a surcharge. */
    difference?: V3BackfillDifference;
    /** The invariants the snapshot breaks, as `<invariant> <part>`. Empty for a good snapshot. */
    violations: string[];
}

/** The meta of a backfilled Order. */
export const V3_BACKFILL_META = { source: 'v3-backfill' };
/** The meta of a backfilled imported Order. */
export const V3_IMPORT_META = { source: 'v3-import' };
export const V3_MIGRATION_ROUNDING = 'v3 migration rounding';
export const V3_MIGRATION_DIFFERENCE = 'v3 migration difference';
export const IMPORTED_ORDER_DIFFERENCE = 'Imported order difference';
/** A difference up to this, in minor units per tax line, is rounding. */
export const V3_ROUNDING_PER_TAX_LINE = 1;
/** The placeholder ID of the shipping line the backfill creates. The row gets its ID on insert. */
export const IMPORTED_SHIPPING_LINE_ID = 'imported';

const DIFFERENCE_PARTS: Record<V3BackfillDifferenceKind, { type: string; description: string; sku: string }> =
    {
        rounding: { type: 'rounding', description: V3_MIGRATION_ROUNDING, sku: 'V3_MIGRATION_ROUNDING' },
        difference: {
            type: 'surcharge',
            description: V3_MIGRATION_DIFFERENCE,
            sku: 'V3_MIGRATION_DIFFERENCE',
        },
        imported: {
            type: 'surcharge',
            description: IMPORTED_ORDER_DIFFERENCE,
            sku: 'IMPORTED_ORDER_DIFFERENCE',
        },
    };

/** The stored tax lines with their amounts when v3.9 wrote them, or as rates only. */
function v3TaxLines(taxLines: TaxLine[] | null): TaxLine[] {
    return taxLines ?? [];
}

/**
 * The tax lines of a part whose tax is `tax`. v3.9's stored amounts are kept when they add up to
 * it, which they do on the prorated value; otherwise the tax is split over the rates.
 */
function snapshotTaxLines(taxLines: TaxLine[], tax: number): SnapshotTaxLine[] {
    if (hasTaxAmounts(taxLines) && sumTaxAmounts(taxLines) === tax) {
        return taxLines.map(t => ({ description: t.description, taxRate: t.taxRate, amount: t.amount ?? 0 }));
    }
    return splitTax(withoutTaxAmounts(taxLines), tax);
}

function steppedAdjustments(adjustments: Adjustment[], net: number[], gross: number[]): PricedAdjustment[] {
    return adjustments.map((adjustment, i) => ({
        adjustmentSource: adjustment.adjustmentSource,
        type: adjustment.type,
        description: adjustment.description,
        amount: net[i + 1] - net[i],
        amountWithTax: gross[i + 1] - gross[i],
        ...(adjustment.data != null ? { data: adjustment.data } : {}),
    }));
}

/**
 * An order line, as v3 showed it. Each adjustment is the step in v3's prorated line total that it
 * causes, so the stored adjustments are totals for the line's current quantity, as v4 stores
 * them, and the totals v4 derives from them are v3's.
 */
export function v3OrderLinePrice(row: V3OrderLineRow): {
    result: OrderLinePriceResult;
    line: V4OrderLineBackfill;
} {
    const taxLines = v3TaxLines(row.taxLines);
    const v3Line = (prefix: Adjustment[]) => new V3OrderLine({ ...row, taxLines, adjustments: prefix });
    const all = row.adjustments ?? [];
    const ordered = [
        ...all.filter(a => a.type === AdjustmentType.PROMOTION),
        ...all.filter(a => a.type !== AdjustmentType.PROMOTION),
    ];
    const full = v3Line(all);
    // Level 0 is the line price, level i + 1 the prorated total after the first i + 1 adjustments.
    const net = [full.linePrice];
    const gross = [full.linePriceWithTax];
    ordered.forEach((_, i) => {
        const partial = i === ordered.length - 1 ? full : v3Line(ordered.slice(0, i + 1));
        net.push(partial.proratedLinePrice);
        gross.push(partial.proratedLinePriceWithTax);
    });
    const last = net.length - 1;
    const adjustments = steppedAdjustments(ordered, net, gross);
    return {
        result: {
            orderLineId: row.id,
            linePrice: net[0],
            linePriceWithTax: gross[0],
            adjustments,
            charges: [],
            taxLines: snapshotTaxLines(taxLines, gross[last] - net[last]),
            unitPrice: full.unitPrice,
            unitPriceWithTax: full.unitPriceWithTax,
            discountedUnitPrice: full.discountedUnitPrice,
            discountedUnitPriceWithTax: full.discountedUnitPriceWithTax,
            proratedUnitPrice: full.proratedUnitPrice,
            proratedUnitPriceWithTax: full.proratedUnitPriceWithTax,
        },
        line: {
            orderLineId: row.id,
            unitPriceChangeSinceAdded: full.unitPriceChangeSinceAdded,
            unitPriceWithTaxChangeSinceAdded: full.unitPriceWithTaxChangeSinceAdded,
            adjustments: row.quantity > 0 ? adjustments : all,
        },
    };
}

/** A shipping line, as v3 showed it, with each discount as the step it causes. */
export function v3ShippingLinePrice(row: V3ShippingLineRow): ShippingLinePriceResult {
    const taxLines = v3TaxLines(row.taxLines);
    const adjustments = row.adjustments ?? [];
    const v3Line = (prefix: Adjustment[]) => new V3ShippingLine({ ...row, taxLines, adjustments: prefix });
    const base = v3Line([]);
    // The net `price` of a gross list price is unrounded in v3; it is rounded once here.
    const net = [roundMoney(base.price)];
    const gross = [base.priceWithTax];
    adjustments.forEach((_, i) => {
        const partial = v3Line(adjustments.slice(0, i + 1));
        net.push(partial.discountedPrice);
        gross.push(partial.discountedPriceWithTax);
    });
    const last = net.length - 1;
    return {
        shippingLineId: row.id,
        price: net[0],
        priceWithTax: gross[0],
        discounts: steppedAdjustments(adjustments, net, gross),
        taxLines: snapshotTaxLines(taxLines, gross[last] - net[last]),
    };
}

/** A surcharge, as v3 showed it. A v3 surcharge was added by an admin or plugin: `intent`. */
export function v3SurchargePrice(row: V3SurchargeRow): SurchargePriceResult & { source: string } {
    const taxLines = v3TaxLines(row.taxLines);
    const v3Surcharge = new V3Surcharge({ ...row, taxLines });
    const price = v3Surcharge.price;
    const priceWithTax = v3Surcharge.priceWithTax;
    return {
        surchargeId: row.id,
        source: 'intent',
        type: 'surcharge',
        description: row.description,
        sku: row.sku,
        price,
        priceWithTax,
        taxLines: snapshotTaxLines(taxLines, priceWithTax - price),
    };
}

/** Splits `total` over parts by cumulative rounding on their quantities. */
function splitByQuantity(total: number, quantities: number[]): number[] {
    const all = quantities.reduce((t, q) => t + q, 0);
    let previous = 0;
    let done = 0;
    return quantities.map(q => {
        done += q;
        const next = all === 0 ? 0 : Math.round((total * done) / all);
        const share = next - previous;
        previous = next;
        return share;
    });
}

const proratedOf = (line: OrderLinePriceResult, withTax: boolean) =>
    line.adjustments.reduce(
        (total, a) => total + (withTax ? a.amountWithTax : a.amount),
        withTax ? line.linePriceWithTax : line.linePrice,
    );

/**
 * The value of a line's cancelled units: the line at its placed quantity minus the line now, both
 * with v3's arithmetic. The 3.8 rescale left item promotions as totals for the current quantity,
 * so they are scaled back up for the placed line. A fully cancelled line kept its adjustments.
 */
function cancelledValue(
    row: V3OrderLineRow,
    current: OrderLinePriceResult,
): Omit<CancellationValue, 'orderLineId' | 'quantity'> {
    const scale = row.quantity > 0 ? row.orderPlacedQuantity / row.quantity : 1;
    const placed = v3OrderLinePrice({
        ...row,
        quantity: row.orderPlacedQuantity,
        adjustments: (row.adjustments ?? []).map(a =>
            a.type === AdjustmentType.PROMOTION ? { ...a, amount: a.amount * scale } : a,
        ),
    }).result;
    const now: OrderLinePriceResult =
        row.quantity > 0
            ? current
            : { ...current, linePrice: 0, linePriceWithTax: 0, adjustments: [], taxLines: [] };
    return {
        price: proratedOf(placed, false) - proratedOf(now, false),
        priceWithTax: proratedOf(placed, true) - proratedOf(now, true),
        linePrice: placed.linePrice - now.linePrice,
        linePriceWithTax: placed.linePriceWithTax - now.linePriceWithTax,
        adjustments: placed.adjustments.map((a, i) => ({
            ...a,
            amount: a.amount - (now.adjustments[i]?.amount ?? 0),
            amountWithTax: a.amountWithTax - (now.adjustments[i]?.amountWithTax ?? 0),
        })),
        charges: [],
        taxLines: placed.taxLines.map((t, i) => ({
            ...t,
            amount: t.amount - (now.taxLines[i]?.amount ?? 0),
        })),
    };
}

/**
 * The `CancellationLine` values of one line. Its v3.9 rows are converted, and the cancelled units
 * without a row (cancelled before v3.9) get a new one. The value of the cancelled units is split
 * over the rows by quantity.
 */
function v3CancellationLines(
    row: V3OrderLineRow,
    current: OrderLinePriceResult,
    rows: V3CancellationLineRow[],
): { values: V4CancellationLineBackfill[]; mismatches: number } {
    const rowQuantity = rows.reduce((total, c) => total + c.quantity, 0);
    const cancelledQuantity = Math.max(row.orderPlacedQuantity - row.quantity, rowQuantity);
    if (cancelledQuantity <= 0) {
        return { values: [], mismatches: 0 };
    }
    const parts: Array<{ quantity: number; row?: V3CancellationLineRow }> = rows.map(c => ({
        quantity: c.quantity,
        row: c,
    }));
    if (cancelledQuantity > rowQuantity) {
        parts.unshift({ quantity: cancelledQuantity - rowQuantity });
    }
    const value = cancelledValue(row, current);
    const split = (total: number) =>
        splitByQuantity(
            total,
            parts.map(p => p.quantity),
        );
    const price = split(value.price);
    const priceWithTax = split(value.priceWithTax);
    const linePrice = split(value.linePrice);
    const linePriceWithTax = split(value.linePriceWithTax);
    const adjustments = value.adjustments.map(a => ({
        a,
        net: split(a.amount),
        gross: split(a.amountWithTax),
    }));
    const taxLines = value.taxLines.map(t => ({ t, amount: split(t.amount) }));
    let mismatches = 0;
    const values = parts.map((part, i): V4CancellationLineBackfill => {
        if (
            part.row?.price != null &&
            (part.row.price !== price[i] || part.row.priceWithTax !== priceWithTax[i])
        ) {
            mismatches++;
        }
        return {
            ...(part.row ? { id: part.row.id } : {}),
            orderLineId: row.id,
            quantity: part.quantity,
            price: price[i],
            priceWithTax: priceWithTax[i],
            linePrice: linePrice[i],
            linePriceWithTax: linePriceWithTax[i],
            adjustments: adjustments.map(x => ({ ...x.a, amount: x.net[i], amountWithTax: x.gross[i] })),
            charges: [],
            taxLines: taxLines.map(x => ({ ...x.t, amount: x.amount[i] })),
        };
    });
    return { values, mismatches };
}

/** A shipping line with no method, from an imported order's stored `shipping` and `shippingWithTax`. */
function importedShippingLine(order: V3OrderRow): ShippingLinePriceResult {
    const tax = order.shippingWithTax - order.shipping;
    return {
        shippingLineId: IMPORTED_SHIPPING_LINE_ID,
        price: order.shipping,
        priceWithTax: order.shippingWithTax,
        discounts: [],
        taxLines:
            tax !== 0
                ? [
                      {
                          description: 'Imported shipping tax',
                          taxRate: order.shipping ? Math.round((tax / order.shipping) * 10000) / 100 : 0,
                          amount: tax,
                          // With its base, the amount stands, so a later pricing run keeps the
                          // stored gross instead of deriving it from the rounded rate.
                          taxBase: order.shipping,
                      },
                  ]
                : [],
    };
}

function countTaxLines(snapshot: OrderPriceSnapshot): number {
    return (
        snapshot.lines.reduce((t, l) => t + l.taxLines.length, 0) +
        snapshot.shippingLines.reduce((t, sl) => t + sl.taxLines.length, 0) +
        snapshot.surcharges.reduce((t, sc) => t + sc.taxLines.length, 0)
    );
}

/** The difference between the parts and v3's stored totals, if there is one. */
function v3Difference(
    order: V3OrderRow,
    snapshot: OrderPriceSnapshot,
    imported: boolean,
): V3BackfillDifference | undefined {
    const price = order.subTotal + order.shipping - snapshot.total;
    const priceWithTax = order.subTotalWithTax + order.shippingWithTax - snapshot.totalWithTax;
    if (price === 0 && priceWithTax === 0) {
        return undefined;
    }
    const shippingDiffers =
        order.shipping !== snapshot.shipping || order.shippingWithTax !== snapshot.shippingWithTax;
    const linesDiffer =
        order.subTotal !== snapshot.subTotal + snapshot.surchargeTotal ||
        order.subTotalWithTax !== snapshot.subTotalWithTax + snapshot.surchargeTotalWithTax;
    const limit = V3_ROUNDING_PER_TAX_LINE * Math.max(1, countTaxLines(snapshot));
    return {
        kind: imported
            ? 'imported'
            : Math.max(Math.abs(price), Math.abs(priceWithTax)) <= limit
              ? 'rounding'
              : 'difference',
        price,
        priceWithTax,
        cause: shippingDiffers && linesDiffer ? 'both' : shippingDiffers ? 'shipping' : 'lines',
    };
}

/** The surcharge that holds a difference. It is `intent`, so a later pricing run keeps it. */
function differenceSurcharge(difference: V3BackfillDifference): SurchargePriceResult & { source: string } {
    const part = DIFFERENCE_PARTS[difference.kind];
    const tax = difference.priceWithTax - difference.price;
    return {
        source: 'intent',
        type: part.type,
        description: part.description,
        sku: part.sku,
        price: difference.price,
        priceWithTax: difference.priceWithTax,
        // With its base, the tax amount stands in a later pricing run, as the rate is 0.
        taxLines:
            tax !== 0
                ? [{ description: part.description, taxRate: 0, amount: tax, taxBase: difference.price }]
                : [],
    };
}

/**
 * The v4 values of one v3 Order, from its stored rows, with v3's arithmetic and no strategy.
 *
 * An imported Order that has no shipping line gets one with no ShippingMethod, from its stored
 * `shipping` and `shippingWithTax`. When the parts don't add up to v3's stored totals, the
 * difference goes into a surcharge, so the totals stay as they were paid.
 */
export function backfillV3Order(rows: V3OrderRows): V4OrderBackfill {
    const { order } = rows;
    const storedShipping = order.shipping !== 0 || order.shippingWithTax !== 0;
    const imported = rows.imported ?? (rows.shippingLines.length === 0 && storedShipping);
    const priced = rows.lines.map(v3OrderLinePrice);
    const shippingLines = rows.shippingLines.map(v3ShippingLinePrice);
    const createdShippingLine =
        imported && rows.shippingLines.length === 0 && storedShipping
            ? importedShippingLine(order)
            : undefined;
    if (createdShippingLine) {
        shippingLines.push(createdShippingLine);
    }
    const surcharges: SurchargePriceResult[] = rows.surcharges.map(v3SurchargePrice);
    const assemble = () =>
        assembleOrderPriceSnapshot(
            {
                lines: priced.map(p => p.result),
                shippingLines,
                surcharges,
                promotions: [],
                status: 'final',
                meta: { ...(imported ? V3_IMPORT_META : V3_BACKFILL_META) },
            },
            {
                reducedLineIds: rows.lines.filter(l => l.quantity < l.orderPlacedQuantity).map(l => l.id),
                grossPricedLineIds: rows.lines.filter(l => l.listPriceIncludesTax).map(l => l.id),
            },
        );
    let snapshot = assemble();
    const difference = v3Difference(order, snapshot, imported);
    if (difference) {
        surcharges.push(differenceSurcharge(difference));
        snapshot = assemble();
    }
    const cancellations = rows.lines.map((row, i) =>
        v3CancellationLines(
            row,
            priced[i].result,
            rows.cancellationLines.filter(c => String(c.orderLineId) === String(row.id)),
        ),
    );
    return {
        snapshot,
        lines: priced.map(p => p.line),
        cancellationLines: cancellations.flatMap(c => c.values),
        cancellationMismatches: cancellations.reduce((total, c) => total + c.mismatches, 0),
        imported,
        importedShippingLine: createdShippingLine,
        difference,
        violations: snapshotViolations(snapshot),
    };
}

function snapshotViolations(snapshot: OrderPriceSnapshot): string[] {
    return (
        validateOrderPriceSnapshot(snapshot)
            // v3 doesn't store an order-level discount before it is shared, so I6 has nothing to check.
            .filter(v => v.invariant !== 'I6')
            .map(v => `${v.invariant} ${v.part}`)
    );
}

/**
 * The column values that the backfill writes for one Order, by property name: the v4 snapshot
 * columns, and the v3 columns whose meaning v4 changes (the order totals, and the adjustments
 * and tax lines of each part).
 */
export interface V4OrderColumnValues {
    order: Record<string, unknown>;
    lines: Array<Record<string, unknown> & { id: ID }>;
    shippingLines: Array<Record<string, unknown> & { id: ID }>;
    surcharges: Array<Record<string, unknown> & { id?: ID }>;
    cancellationLines: Array<Record<string, unknown> & { id?: ID }>;
}

/** The column values of a backfilled Order, as a pricing run stores them. */
export function v4ColumnValues(backfill: V4OrderBackfill): V4OrderColumnValues {
    const { snapshot } = backfill;
    return {
        order: {
            subTotal: snapshot.subTotal,
            subTotalWithTax: snapshot.subTotalWithTax,
            surchargeTotal: snapshot.surchargeTotal,
            surchargeTotalWithTax: snapshot.surchargeTotalWithTax,
            shipping: snapshot.shipping,
            shippingWithTax: snapshot.shippingWithTax,
            total: snapshot.total,
            totalWithTax: snapshot.totalWithTax,
            pricingStatus: snapshot.status,
            taxSummary: snapshot.taxSummary,
            pricingMeta: snapshot.meta ?? null,
            pricingProblems: snapshot.problems?.length ? snapshot.problems : null,
        },
        lines: snapshot.lines.map((ls, i) => ({
            id: ls.orderLineId,
            linePrice: ls.linePrice,
            linePriceWithTax: ls.linePriceWithTax,
            discountedLinePrice: ls.discountedLinePrice,
            discountedLinePriceWithTax: ls.discountedLinePriceWithTax,
            proratedLinePrice: ls.proratedLinePrice,
            proratedLinePriceWithTax: ls.proratedLinePriceWithTax,
            unitPrice: ls.unitPrice,
            unitPriceWithTax: ls.unitPriceWithTax,
            discountedUnitPrice: ls.discountedUnitPrice,
            discountedUnitPriceWithTax: ls.discountedUnitPriceWithTax,
            proratedUnitPrice: ls.proratedUnitPrice,
            proratedUnitPriceWithTax: ls.proratedUnitPriceWithTax,
            unitPriceChangeSinceAdded: backfill.lines[i].unitPriceChangeSinceAdded,
            unitPriceWithTaxChangeSinceAdded: backfill.lines[i].unitPriceWithTaxChangeSinceAdded,
            adjustments: backfill.lines[i].adjustments,
            charges: ls.charges,
            taxLines: ls.taxLines,
            pricingKey: null,
        })),
        shippingLines: snapshot.shippingLines.map(ss => ({
            id: ss.shippingLineId,
            // The shipping line of an imported Order is new, with no ShippingMethod.
            ...(ss.shippingLineId === IMPORTED_SHIPPING_LINE_ID
                ? { shippingMethodId: null, listPrice: ss.price, listPriceIncludesTax: false }
                : {}),
            price: ss.price,
            priceWithTax: ss.priceWithTax,
            discountedPrice: ss.discountedPrice,
            discountedPriceWithTax: ss.discountedPriceWithTax,
            adjustments: ss.discounts,
            charges: [],
            taxLines: ss.taxLines,
        })),
        surcharges: snapshot.surcharges.map(sur => ({
            id: sur.surchargeId,
            // A new surcharge (a difference) also needs its intent: net, at its price.
            ...(sur.surchargeId == null
                ? {
                      description: sur.description,
                      sku: sur.sku,
                      listPrice: sur.price,
                      listPriceIncludesTax: false,
                  }
                : {}),
            type: sur.type,
            source: (sur as { source?: string }).source ?? 'intent',
            price: sur.price,
            priceWithTax: sur.priceWithTax,
            taxLines: sur.taxLines,
        })),
        cancellationLines: backfill.cancellationLines.map(c => ({
            id: c.id,
            orderLineId: c.orderLineId,
            quantity: c.quantity,
            price: c.price,
            priceWithTax: c.priceWithTax,
            linePrice: c.linePrice,
            linePriceWithTax: c.linePriceWithTax,
            adjustments: c.adjustments,
            charges: c.charges,
            taxLines: c.taxLines,
        })),
    };
}
