import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { PricedAdjustment, PricedTaxLine } from '../common/order-pricing/order-price-snapshot-types';
import { roundMoney } from '../common/round-money';
import { StoredTaxLine, sumTaxAmounts, withoutTaxAmounts } from '../common/tax-utils';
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
import { countTaxLines } from '../service/helpers/order-pricing/rounding-part-limit';

import { hasTaxAmounts, V3OrderLine, V3ShippingLine, V3Surcharge } from './v4_0_order_pricing_v3_arithmetic';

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
 * A cancellation of an OrderLine that has no v3.9 `CancellationLine` row, from the Order's
 * `ORDER_CANCELLATION` history entries.
 */
export interface V3LineCancellation {
    quantity: number;
    /**
     * Whether v3.8 or later made it. v3.8 rescaled the item promotions of the line to its new
     * quantity at each cancellation; before v3.8 they stayed as they were.
     */
    rescaled: boolean;
    /**
     * Whether the Order was modified after it. A modification repriced the line, so the stored
     * line no longer shows what the cancelled units were worth.
     */
    beforeModification: boolean;
    /** When it was made: the time of its history entry. */
    cancelledAt?: Date;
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
    taxLines: StoredTaxLine[] | null;
    quotedLinePrice?: number | null;
    quotedQuantity?: number | null;
    /**
     * The cancellations of the line that have no v3.9 `CancellationLine` row, oldest first. They
     * are older than the line's v3.9 rows. A unit that a modification removed isn't cancelled.
     */
    cancellations: V3LineCancellation[];
    /**
     * The quantity basis that the v3.8 migration was given for the line in
     * `ambiguousOrderLineQuantityBases`, if it was.
     */
    v38MigrationBasis?: number;
}

/**
 * The stored v3 values of a ShippingLine that the backfill reads.
 */
export interface V3ShippingLineRow {
    id: ID;
    listPrice: number;
    listPriceIncludesTax: boolean;
    adjustments: Adjustment[] | null;
    taxLines: StoredTaxLine[] | null;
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
    taxLines: StoredTaxLine[] | null;
}

/**
 * A v3.9 `CancellationLine`: its quantity and, when v3.9 wrote them, its net and gross. Before
 * v3.9 a cancellation has no row. The rows of a line are given oldest first.
 */
export interface V3CancellationLineRow {
    id: ID;
    orderLineId: ID;
    quantity: number;
    price: number | null;
    priceWithTax: number | null;
    /** Whether the Order was modified after the cancellation. */
    beforeModification: boolean;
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
    /** Whether the Order was imported from another platform. */
    imported: boolean;
    /**
     * Whether the Order was placed (it has an `orderPlacedAt`). An Order that wasn't, such as an
     * open cart, gets no difference surcharge.
     */
    placed: boolean;
    /** Whether the Order has an OrderModification. */
    modified: boolean;
    /**
     * Whether the v3.8 migration `rescaleOrderLinePromotionAdjustments` ran on the database. It
     * rescaled the item promotions of lines that were partly cancelled before v3.8.
     */
    v38MigrationRan: boolean;
}

/**
 * @description
 * The kind of the surcharge that holds a difference between the parts of a v3 Order and its
 * stored totals:
 *
 * - `rounding`: "v3 migration rounding", up to 1 minor unit per tax line
 * - `difference`: "v3 migration difference", a larger difference on an Order that wasn't imported
 * - `imported`: "Imported order difference", any difference on an imported Order
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export type V3BackfillDifferenceKind = 'rounding' | 'difference' | 'imported';

/**
 * @description
 * A difference between the parts of a v3 Order and its stored totals. The backfill adds it to
 * the Order as a surcharge, so the totals stay as they were paid.
 *
 * @docsCategory migration
 * @since 4.0.0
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
 * the line's other rows, and has the time of its first cancellation when that is known.
 */
export interface V4CancellationLineBackfill extends CancellationValue {
    id?: ID;
    createdAt?: Date;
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
     * cancelled units. A v3.9 row keeps its stored value.
     */
    cancellationMismatches: number;
    /**
     * The new `CancellationLine` rows that would be worth less than 0, because the v3.9 rows of
     * the line hold more than its cancellations took off it. They get 0.
     */
    clampedCancellations: number;
    /**
     * The `CancellationLine` rows whose units were cancelled before a modification and have no
     * stored value. They are worth 0, so a refund of those units needs its amount set by hand.
     */
    unvaluedCancellations: number;
    /**
     * The new `CancellationLine` rows, and the v3.9 rows without a stored value, whose value is
     * the lowest the stored rows allow. A v3.8 cancellation rounded the item promotions it
     * rescaled, so the amount before it isn't always known. The lowest amount gives the largest
     * discount: the value may be short of what was paid by the rounding, and is never more.
     */
    estimatedCancellations: number;
    /**
     * The lines whose item promotions the backfill rescaled as the v3.8 migration would have, on a
     * database it didn't run on, from an amount that more than one amount fits. The lowest is
     * taken, so the line's promotion may be larger than v3 applied by the rounding.
     */
    estimatedMigrationLines: number;
    imported: boolean;
    /**
     * The shipping line to create for an imported Order that has none, from its stored `shipping`
     * and `shippingWithTax`. It has no ShippingMethod, and it is in the snapshot with the ID
     * `'imported'`.
     */
    importedShippingLine?: ShippingLinePriceResult;
    /** The difference from v3's stored totals, which the snapshot holds as a surcharge. */
    difference?: V3BackfillDifference;
    /**
     * The difference from v3's stored totals of an Order that wasn't placed. It gets no surcharge:
     * its totals become the sum of its parts, as v3 would have recalculated them on the cart's
     * next change, and nothing has been paid. This is how far its stored totals moved.
     */
    repricedCart?: V3BackfillDifference;
    /**
     * The invariants the snapshot and the `CancellationLine` values break, as `<invariant> <part>`.
     * Empty for a good snapshot. Besides the snapshot's own, a `CancellationLine` must not be
     * worth less than 0 (C1), and its parts must add up to its value (C2).
     */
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

/** The SKUs of the surcharges that hold a difference. A redo of an Order deletes them first. */
export const V3_BACKFILL_SURCHARGE_SKUS: readonly string[] = Object.values(DIFFERENCE_PARTS).map(p => p.sku);

/**
 * The tax lines of a part whose tax is `tax`. v3.9's stored amounts are kept when they add up to
 * it, which they do on the prorated value; otherwise the tax is split over the rates.
 */
function snapshotTaxLines(taxLines: StoredTaxLine[], tax: number): PricedTaxLine[] {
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
    const taxLines = row.taxLines ?? [];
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
    const taxLines = row.taxLines ?? [];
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

/**
 * The v4 columns of a shipping line that belongs to no order. v3 can leave such a line behind
 * when it replaces the shipping lines of an order with several (TypeORM sets the `orderId` of the
 * replaced line to NULL). No order sums it, so it gets the prices v3 showed for it, and the
 * constraints of the snapshot columns can be set.
 */
export function v4DetachedShippingLineValues(row: V3ShippingLineRow): Record<string, unknown> & { id: ID } {
    const priced = v3ShippingLinePrice(row);
    return {
        id: row.id,
        price: priced.price,
        priceWithTax: priced.priceWithTax,
        discountedPrice: priced.price + sumOf(priced.discounts.map(d => d.amount)),
        discountedPriceWithTax: priced.priceWithTax + sumOf(priced.discounts.map(d => d.amountWithTax)),
        adjustments: priced.discounts,
        taxLines: priced.taxLines,
    };
}

/**
 * The v4 columns of an order line or a surcharge that belongs to no order: those of an order that
 * has only this row. See {@link v4DetachedShippingLineValues}.
 */
function valuesOfOrderWith(rows: Pick<V3OrderRows, 'lines' | 'surcharges'>): V4OrderColumnValues {
    return v4ColumnValues(
        backfillV3Order({
            order: { id: 0, subTotal: 0, subTotalWithTax: 0, shipping: 0, shippingWithTax: 0 },
            ...rows,
            shippingLines: [],
            cancellationLines: [],
            imported: false,
            placed: false,
            modified: false,
            // Without the order's history, nothing tells whether the 3.8 migration missed the line
            v38MigrationRan: true,
        }),
    );
}

/** The v4 columns of an order line that belongs to no order, with the prices v3 showed for it. */
export function v4DetachedOrderLineValues(row: V3OrderLineRow): Record<string, unknown> & { id: ID } {
    return valuesOfOrderWith({ lines: [row], surcharges: [] }).lines[0];
}

/** The v4 columns of a surcharge that belongs to no order, with the prices v3 showed for it. */
export function v4DetachedSurchargeValues(row: V3SurchargeRow): Record<string, unknown> & { id: ID } {
    return { ...valuesOfOrderWith({ lines: [], surcharges: [row] }).surcharges[0], id: row.id };
}

/**
 * A surcharge, as v3 showed it. A v3 surcharge was added by an admin or plugin, so it has no
 * `source`, and a pricing run keeps it.
 */
export function v3SurchargePrice(row: V3SurchargeRow): SurchargePriceResult {
    const taxLines = row.taxLines ?? [];
    const v3Surcharge = new V3Surcharge({ ...row, taxLines });
    const price = v3Surcharge.price;
    const priceWithTax = v3Surcharge.priceWithTax;
    return {
        surchargeId: row.id,
        type: 'surcharge',
        description: row.description,
        sku: row.sku,
        price,
        priceWithTax,
        taxLines: snapshotTaxLines(taxLines, priceWithTax - price),
    };
}

/** The value of some units of a line, with the parts it is made of. */
type LineValue = Omit<CancellationValue, 'orderLineId' | 'quantity'>;

const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** The value of a line as v3 showed it. A line with no units is worth 0. */
function lineValue(line: OrderLinePriceResult, quantity: number): LineValue {
    const value: LineValue = {
        price: line.linePrice + sumOf(line.adjustments.map(a => a.amount)),
        priceWithTax: line.linePriceWithTax + sumOf(line.adjustments.map(a => a.amountWithTax)),
        linePrice: line.linePrice,
        linePriceWithTax: line.linePriceWithTax,
        adjustments: line.adjustments,
        charges: [],
        taxLines: line.taxLines,
    };
    return quantity > 0 ? value : zeroValue(value);
}

/** `a` minus `b`, part by part. Both come from the same line, so their parts line up. */
function subtractValue(a: LineValue, b: LineValue): LineValue {
    return {
        price: a.price - b.price,
        priceWithTax: a.priceWithTax - b.priceWithTax,
        linePrice: a.linePrice - b.linePrice,
        linePriceWithTax: a.linePriceWithTax - b.linePriceWithTax,
        adjustments: a.adjustments.map((adjustment, i) => ({
            ...adjustment,
            amount: adjustment.amount - (b.adjustments[i]?.amount ?? 0),
            amountWithTax: adjustment.amountWithTax - (b.adjustments[i]?.amountWithTax ?? 0),
        })),
        charges: [],
        taxLines: a.taxLines.map((t, i) => ({ ...t, amount: t.amount - (b.taxLines[i]?.amount ?? 0) })),
    };
}

/** The value with every amount set to 0, keeping its parts. */
function zeroValue(value: LineValue): LineValue {
    return {
        price: 0,
        priceWithTax: 0,
        linePrice: 0,
        linePriceWithTax: 0,
        adjustments: value.adjustments.map(a => ({ ...a, amount: 0, amountWithTax: 0 })),
        charges: [],
        taxLines: value.taxLines.map(t => ({ ...t, amount: 0 })),
    };
}

/**
 * The value with the given net and gross. The difference goes on the line price, and the tax
 * lines are made to add up to the new tax, so the parts still add up.
 */
function valueWithTotals(value: LineValue, price: number, priceWithTax: number): LineValue {
    if (price === value.price && priceWithTax === value.priceWithTax) {
        return value;
    }
    const taxLines = value.taxLines.slice();
    const taxDifference = priceWithTax - price - sumOf(taxLines.map(t => t.amount));
    if (taxLines.length) {
        const last = taxLines.length - 1;
        taxLines[last] = { ...taxLines[last], amount: taxLines[last].amount + taxDifference };
    }
    return {
        ...value,
        price,
        priceWithTax,
        linePrice: value.linePrice + price - value.price,
        linePriceWithTax: value.linePriceWithTax + priceWithTax - value.priceWithTax,
        taxLines,
    };
}

/**
 * A rescale of the item promotions of a line by `to / from`: at a v3.8 cancellation, which
 * rounds with `roundMoney`, or by the v3.8 migration, which rounds with `Math.round`.
 */
interface Rescale {
    to: number;
    from: number;
    migration: boolean;
}

/** An item promotion amount after a rescale, with v3's own expressions. */
function applyRescale(amount: number, rescale: Rescale): number {
    const factor = rescale.to / rescale.from;
    return rescale.migration ? Math.round(amount * factor) : roundMoney(amount * factor);
}

/**
 * The lowest whole amount that v3's rescale of an item promotion turns into `amount`. The
 * rescale rounds, so the amount before it isn't always known; the lowest one gives the largest
 * discount, so the cancelled units are never worth more than was paid for them.
 */
function amountBeforeRescale(amount: number, rescale: Rescale): { amount: number; known: boolean } {
    const { to, from } = rescale;
    const lowest = Math.floor(((amount - 0.5) * from) / to) - 1;
    const highest = Math.ceil(((amount + 0.5) * from) / to) + 1;
    const candidates: number[] = [];
    for (let candidate = lowest; candidate <= highest; candidate++) {
        if (applyRescale(candidate, rescale) === amount) {
            candidates.push(candidate);
        }
    }
    return candidates.length
        ? { amount: candidates[0], known: candidates.length === 1 }
        : { amount: Math.round((amount * from) / to), known: false };
}

/** A cancellation of a line, from its history or its v3.9 row, oldest first. */
interface CancellationStep {
    quantity: number;
    rescaled: boolean;
    beforeModification: boolean;
    cancelledAt?: Date;
    row?: V3CancellationLineRow;
}

/** The steps of a line's cancellations: its history, then its v3.9 rows. */
function cancellationSteps(row: V3OrderLineRow, rows: V3CancellationLineRow[]): CancellationStep[] {
    return [
        ...row.cancellations.map(c => ({ ...c })),
        ...rows.map(r => ({
            quantity: r.quantity,
            rescaled: true,
            beforeModification: r.beforeModification,
            row: r,
        })),
    ];
}

/**
 * The rescales of a line's item promotions over its cancellations after its last modification,
 * oldest first. Each array has an entry for each step.
 */
interface PromotionRescales {
    /** The quantity before each step, and the quantity after the last. */
    quantities: number[];
    /** The v3.8 migration's rescale, if it ran just before the step. */
    migrationBefore: Array<Rescale | undefined>;
    /** The rescale at the step, if v3.8 or later made it and units are left. */
    rescaleAt: Array<Rescale | undefined>;
    /** The migration's rescale, if it ran after every step. */
    migrationAtEnd?: Rescale;
    /** Whether a step was made before v3.8. */
    unrescaled: boolean;
}

/**
 * The basis the v3.8 migration rescaled from: the one it was given, else the placed quantity, or
 * for a modified Order the quantity after its last modification.
 */
function v38MigrationBasis(row: V3OrderLineRow, startQuantity: number, modified: boolean): number {
    return row.v38MigrationBasis ?? (modified ? startQuantity : row.orderPlacedQuantity);
}

function promotionRescales(
    row: V3OrderLineRow,
    steps: CancellationStep[],
    modified: boolean,
    migrationRan: boolean,
): PromotionRescales {
    const startQuantity = row.quantity + sumOf(steps.map(s => s.quantity));
    const migrationBasis = v38MigrationBasis(row, startQuantity, modified);
    const migration = (quantity: number): Rescale | undefined =>
        migrationRan && quantity > 0 && quantity < row.orderPlacedQuantity && migrationBasis !== quantity
            ? { to: quantity, from: migrationBasis, migration: true }
            : undefined;
    const quantities = [startQuantity];
    const migrationBefore: Array<Rescale | undefined> = [];
    const rescaleAt: Array<Rescale | undefined> = [];
    let migrated = false;
    let unrescaled = false;
    steps.forEach((step, i) => {
        const quantity = quantities[i];
        const remaining = quantity - step.quantity;
        migrationBefore.push(step.rescaled && !migrated && unrescaled ? migration(quantity) : undefined);
        migrated = migrated || step.rescaled;
        unrescaled = unrescaled || !step.rescaled;
        rescaleAt.push(
            step.rescaled && remaining > 0 ? { to: remaining, from: quantity, migration: false } : undefined,
        );
        quantities.push(remaining);
    });
    const migrationAtEnd = !migrated && unrescaled ? migration(row.quantity) : undefined;
    return { quantities, migrationBefore, rescaleAt, migrationAtEnd, unrescaled };
}

/**
 * The line as the v3.8 migration would have left it, on a database where it didn't run. v4 reads
 * item promotions as totals for the current quantity, which the migration made them, so the
 * amounts before the cancellations are rebuilt and the migration's rescale is applied to them.
 */
function withV38Migration(
    row: V3OrderLineRow,
    rows: V3CancellationLineRow[],
    modified: boolean,
): { row: V3OrderLineRow; estimated: boolean } {
    const steps = cancellationSteps(row, rows).filter(s => !s.beforeModification);
    const without = promotionRescales(row, steps, modified, false);
    if (!without.unrescaled) {
        return { row, estimated: false };
    }
    let estimated = false;
    const withMigration = promotionRescales(row, steps, modified, true);
    const migrate = (amount: number) => {
        let value = amount;
        for (let i = steps.length - 1; i >= 0; i--) {
            const rescale = without.rescaleAt[i];
            if (rescale) {
                const undone = amountBeforeRescale(value, rescale);
                estimated = estimated || !undone.known;
                value = undone.amount;
            }
        }
        steps.forEach((_, i) => {
            for (const rescale of [withMigration.migrationBefore[i], withMigration.rescaleAt[i]]) {
                value = rescale ? applyRescale(value, rescale) : value;
            }
        });
        return withMigration.migrationAtEnd ? applyRescale(value, withMigration.migrationAtEnd) : value;
    };
    const adjustments = (row.adjustments ?? []).map(a =>
        a.type === AdjustmentType.PROMOTION ? { ...a, amount: migrate(a.amount) } : a,
    );
    return { row: { ...row, adjustments }, estimated };
}

/**
 * The values of a line's cancellations after its last modification, from the line as it was
 * before them and after each of them. v3 stored only the line as it is now, so the earlier lines
 * are rebuilt by undoing, newest first, each rescale of the item promotions:
 *
 * - v3.8 and later rescaled them to the new quantity at each cancellation, except to 0
 * - before v3.8 they stayed as they were, until the v3.8 migration, if it ran, rescaled a partly
 *   cancelled line (above 0, below its placed quantity) to its quantity at the time, from the
 *   basis of {@link v38MigrationBasis}
 *
 * `estimated` says, for each step and for the line before them, whether a rescale had to be
 * undone that more than one amount fits.
 */
function valuesAfterModification(
    row: V3OrderLineRow,
    now: LineValue,
    steps: CancellationStep[],
    modified: boolean,
): { before: LineValue; steps: LineValue[]; estimated: boolean[]; beforeEstimated: boolean } {
    const { quantities, migrationBefore, rescaleAt, migrationAtEnd } = promotionRescales(
        row,
        steps,
        modified,
        true,
    );
    const all = row.adjustments ?? [];
    const promotionIndexes = all.flatMap((a, i) => (a.type === AdjustmentType.PROMOTION ? [i] : []));
    let estimated = false;
    const undo = (stored: number[], rescale?: Rescale) =>
        stored.map(amount => {
            if (!rescale) {
                return amount;
            }
            const undone = amountBeforeRescale(amount, rescale);
            estimated = estimated || !undone.known;
            return undone.amount;
        });
    const valueAt = (quantity: number, promotions: number[]) =>
        lineValue(
            v3OrderLinePrice({
                ...row,
                quantity,
                adjustments: all.map((a, i) =>
                    promotionIndexes.includes(i)
                        ? { ...a, amount: promotions[promotionIndexes.indexOf(i)] }
                        : a,
                ),
            }).result,
            quantity,
        );
    // Newest first: the line after each step, then before it, then before the migration if it
    // ran just before the step. A migration changes the line without cancelling units.
    let amounts = undo(
        promotionIndexes.map(i => all[i].amount),
        migrationAtEnd,
    );
    let afterStep = migrationAtEnd ? valueAt(row.quantity, amounts) : now;
    const values: LineValue[] = [];
    const stepEstimated: boolean[] = [];
    for (let i = steps.length - 1; i >= 0; i--) {
        amounts = undo(amounts, rescaleAt[i]);
        const beforeStep = valueAt(quantities[i], amounts);
        values[i] = subtractValue(beforeStep, afterStep);
        stepEstimated[i] = estimated;
        amounts = undo(amounts, migrationBefore[i]);
        afterStep = migrationBefore[i] ? valueAt(quantities[i], amounts) : beforeStep;
    }
    return { before: afterStep, steps: values, estimated: stepEstimated, beforeEstimated: estimated };
}

/**
 * The `CancellationLine` values of one line. Its v3.9 rows keep the value they were recorded
 * with, which may have been refunded against. The units cancelled before v3.9 get new rows,
 * before the v3.9 rows:
 *
 * - those cancelled after the line's last modification are worth what the cancellations took off
 *   the line, less what the v3.9 rows of those cancellations hold, and never less than 0
 * - those cancelled before it are worth 0: the modification repriced the line, so what was paid
 *   for them isn't stored
 */
function v3CancellationLines(
    row: V3OrderLineRow,
    current: OrderLinePriceResult,
    rows: V3CancellationLineRow[],
    modified: boolean,
): {
    values: V4CancellationLineBackfill[];
    mismatches: number;
    clamped: number;
    unvalued: number;
    estimated: number;
} {
    const steps = cancellationSteps(row, rows);
    if (steps.length === 0) {
        return { values: [], mismatches: 0, clamped: 0, unvalued: 0, estimated: 0 };
    }
    const now = lineValue(current, row.quantity);
    const zero = zeroValue(now);
    const afterSteps = steps.filter(s => !s.beforeModification);
    const replay = valuesAfterModification(row, now, afterSteps, modified);
    let mismatches = 0;
    let clamped = 0;
    let unvalued = 0;
    let estimated = 0;
    const v39Values = new Map<V3CancellationLineRow, LineValue>();
    for (const step of steps) {
        if (!step.row) {
            continue;
        }
        const i = afterSteps.indexOf(step);
        const computed = i >= 0 ? replay.steps[i] : undefined;
        const { price, priceWithTax } = step.row;
        if (price != null && priceWithTax != null) {
            if (computed && (computed.price !== price || computed.priceWithTax !== priceWithTax)) {
                mismatches++;
            }
            v39Values.set(step.row, valueWithTotals(computed ?? zero, price, priceWithTax));
        } else {
            if (!computed) {
                unvalued++;
            } else if (replay.estimated[i]) {
                estimated++;
            }
            v39Values.set(step.row, computed ?? zero);
        }
    }
    const newRow = (group: CancellationStep[], value: LineValue): V4CancellationLineBackfill => {
        const createdAt = group.find(s => s.cancelledAt)?.cancelledAt;
        return {
            orderLineId: row.id,
            quantity: sumOf(group.map(s => s.quantity)),
            ...value,
            ...(createdAt ? { createdAt } : {}),
        };
    };
    const values: V4CancellationLineBackfill[] = [];
    const olderBefore = steps.filter(s => !s.row && s.beforeModification);
    if (olderBefore.length) {
        unvalued++;
        values.push(newRow(olderBefore, zero));
    }
    const olderAfter = afterSteps.filter(s => !s.row);
    if (olderAfter.length) {
        let value = subtractValue(replay.before, now);
        for (const step of afterSteps) {
            const stored = step.row && v39Values.get(step.row);
            if (stored) {
                value = subtractValue(value, stored);
            }
        }
        if (value.price < 0 || value.priceWithTax < 0) {
            clamped++;
            value = zero;
        } else if (replay.beforeEstimated) {
            estimated++;
        }
        values.push(newRow(olderAfter, value));
    }
    for (const step of steps) {
        if (step.row) {
            values.push({
                id: step.row.id,
                orderLineId: row.id,
                quantity: step.row.quantity,
                ...(v39Values.get(step.row) as LineValue),
            });
        }
    }
    return { values, mismatches, clamped, unvalued, estimated };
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
                          // The amount and its base are what was paid; the rate is only a
                          // rounded reconstruction. With its base, the amount stands, so a later
                          // pricing run keeps the stored gross instead of deriving it from the rate.
                          taxBase: order.shipping,
                      },
                  ]
                : [],
    };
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

/** The surcharge that holds a difference. It has no `source`, so a later pricing run keeps it. */
function differenceSurcharge(difference: V3BackfillDifference): SurchargePriceResult {
    const part = DIFFERENCE_PARTS[difference.kind];
    const tax = difference.priceWithTax - difference.price;
    return {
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
 * `shipping` and `shippingWithTax`. When the parts of a placed Order don't add up to v3's stored
 * totals, the difference goes into a surcharge, so the totals stay as they were paid. An Order
 * that wasn't placed takes the sum of its parts instead.
 */
export function backfillV3Order(rows: V3OrderRows): V4OrderBackfill {
    const { order } = rows;
    const storedShipping = order.shipping !== 0 || order.shippingWithTax !== 0;
    const { imported } = rows;
    const cancellationLinesOf = (row: V3OrderLineRow) =>
        rows.cancellationLines.filter(c => String(c.orderLineId) === String(row.id));
    const migrated = rows.lines.map(row =>
        rows.v38MigrationRan
            ? { row, estimated: false }
            : withV38Migration(row, cancellationLinesOf(row), rows.modified),
    );
    const lines = migrated.map(m => m.row);
    const priced = lines.map(v3OrderLinePrice);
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
                grossPricedLineIds: lines.filter(l => l.listPriceIncludesTax).map(l => l.id),
            },
        );
    let snapshot = assemble();
    const stored = v3Difference(order, snapshot, imported);
    const difference = rows.placed ? stored : undefined;
    if (difference) {
        surcharges.push(differenceSurcharge(difference));
        snapshot = assemble();
    }
    const cancellations = lines.map((row, i) =>
        v3CancellationLines(row, priced[i].result, cancellationLinesOf(row), rows.modified),
    );
    return {
        snapshot,
        lines: priced.map(p => p.line),
        cancellationLines: cancellations.flatMap(c => c.values),
        cancellationMismatches: sumOf(cancellations.map(c => c.mismatches)),
        clampedCancellations: sumOf(cancellations.map(c => c.clamped)),
        unvaluedCancellations: sumOf(cancellations.map(c => c.unvalued)),
        estimatedCancellations: sumOf(cancellations.map(c => c.estimated)),
        estimatedMigrationLines: migrated.filter(m => m.estimated).length,
        imported,
        importedShippingLine: createdShippingLine,
        difference,
        repricedCart: rows.placed ? undefined : stored,
        violations: [
            ...snapshotViolations(snapshot),
            ...cancellations.flatMap(c => c.values.flatMap(cancellationViolations)),
        ],
    };
}

function cancellationViolations(c: V4CancellationLineBackfill): string[] {
    const part = `CancellationLine ${c.id ?? 'new'} of OrderLine ${c.orderLineId}`;
    const adds =
        c.linePrice + sumOf(c.adjustments.map(a => a.amount)) === c.price &&
        c.linePriceWithTax + sumOf(c.adjustments.map(a => a.amountWithTax)) === c.priceWithTax &&
        sumOf(c.taxLines.map(t => t.amount)) === c.priceWithTax - c.price;
    return [...(c.price < 0 || c.priceWithTax < 0 ? [`C1 ${part}`] : []), ...(adds ? [] : [`C2 ${part}`])];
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
            // Added by an admin or plugin in v3, or by the backfill: a pricing run keeps it.
            source: null,
            price: sur.price,
            priceWithTax: sur.priceWithTax,
            taxLines: sur.taxLines,
        })),
        cancellationLines: backfill.cancellationLines.map(c => ({
            id: c.id,
            ...(c.createdAt ? { createdAt: c.createdAt } : {}),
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
