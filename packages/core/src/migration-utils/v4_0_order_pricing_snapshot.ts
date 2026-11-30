/* eslint-disable no-console */
import { AdjustmentType, HistoryEntryType, TaxLine } from '@vendure/common/lib/generated-types';
import { EntityMetadata, QueryRunner } from 'typeorm';

import {
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
} from '../common/order-pricing/order-price-snapshot-types';
import { OrderLinePricingInput } from '../common/order-pricing/price-arithmetic';
import {
    priceLineFromRates,
    priceShippingLineFromRates,
    priceSurchargeFromRates,
} from '../config/order/default-order-pricing-strategy';
import {
    OrderLinePriceResult,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from '../config/order/order-pricing-strategy';
import { coreEntitiesMap } from '../entity/entities';
import type { OrderLine } from '../entity/order-line/order-line.entity';
import type { ShippingLine } from '../entity/shipping-line/shipping-line.entity';
import type { Surcharge } from '../entity/surcharge/surcharge.entity';
import {
    assembleOrderPriceSnapshot,
    OrderPriceSnapshot,
    validateOrderPriceSnapshot,
} from '../service/helpers/order-pricing/order-price-snapshot';

// ---------------------------------------------------------------------------------------------
// The arithmetic: one order, from its stored v3 rows
// ---------------------------------------------------------------------------------------------

export interface BackfillOrderRow {
    id: string | number;
    /** v3's stored totals. `subTotal` includes the surcharges in v3. */
    subTotal: number;
    subTotalWithTax: number;
    shipping: number;
    shippingWithTax: number;
}

export interface BackfillLineRow {
    id: string | number;
    listPrice: number;
    listPriceIncludesTax: boolean;
    initialListPrice: number | null;
    quantity: number;
    orderPlacedQuantity: number;
    adjustments: any[];
    taxLines: TaxLine[];
    quotedLinePrice?: number | null;
    quotedQuantity?: number | null;
}

export interface BackfillShippingLineRow {
    id: string | number;
    listPrice: number;
    listPriceIncludesTax: boolean;
    adjustments: any[];
    taxLines: TaxLine[];
}

export interface BackfillSurchargeRow {
    id: string | number;
    description: string;
    sku: string;
    listPrice: number;
    listPriceIncludesTax: boolean;
    taxLines: TaxLine[];
}

/** A 3.9 `CancellationLine` row: quantity and, when 3.9 wrote them, its net and gross. */
export interface BackfillCancellationRow {
    id: string | number;
    orderLineId: string | number;
    quantity: number;
    price: number | null;
    priceWithTax: number | null;
}

export interface BackfillCancellationValue {
    /** Missing for a cancellation from before 3.9, which has no row yet. */
    id?: string | number;
    orderLineId: string | number;
    quantity: number;
    price: number;
    priceWithTax: number;
    linePrice: number;
    linePriceWithTax: number;
    adjustments: PricedAdjustment[];
    charges: PricedCharge[];
    taxLines: SnapshotTaxLine[];
}

export interface BackfillOrderInput {
    order: BackfillOrderRow;
    lines: BackfillLineRow[];
    shippingLines: BackfillShippingLineRow[];
    surcharges: BackfillSurchargeRow[];
    cancellations: BackfillCancellationRow[];
    /**
     * Whether the order was imported from another platform, from the `isImportedOrder` option.
     * Without it, an order with a stored `shipping` and no shipping line counts as imported.
     */
    imported?: boolean;
}

/**
 * The kind of the surcharge that holds a difference from v3's stored totals:
 *
 * - `rounding`: "v3 migration rounding", up to {@link V3_ROUNDING_PER_TAX_LINE} per tax line
 * - `difference`: "v3 migration difference", a larger difference on an order that wasn't imported
 * - `imported`: "Imported order difference", any difference on an imported order
 */
export type BackfillDifferenceKind = 'rounding' | 'difference' | 'imported';

export interface BackfillDifference {
    kind: BackfillDifferenceKind;
    price: number;
    priceWithTax: number;
    /** Which stored totals differ: the lines (with surcharges), the shipping, or both. */
    cause: 'lines' | 'shipping' | 'both';
}

export interface BackfillOrderResult {
    snapshot: OrderPriceSnapshot;
    /** Set when the order is imported: `pricingMeta` is `{ source: 'v3-import' }`. */
    imported: boolean;
    /**
     * The shipping line created for an imported order from its stored `shipping`, with no method.
     * It is in the snapshot with the ID {@link IMPORTED_SHIPPING_LINE_ID}.
     */
    importedShippingLine?: ShippingLinePriceResult;
    /** The surcharge that holds a difference from v3's stored totals, so the totals stay as paid. */
    difference?: BackfillDifference;
    cancellations: BackfillCancellationValue[];
    /** 3.9 rows whose stored net or gross differs from the value derived from the line. */
    cancellationMismatches: number;
    violations: string[];
}

export const V3_MIGRATION_ROUNDING = 'v3 migration rounding';
export const V3_MIGRATION_DIFFERENCE = 'v3 migration difference';
export const IMPORTED_ORDER_DIFFERENCE = 'Imported order difference';
/** The `roundingPartLimit` default (RFC 6.9): a difference up to this, per tax line, is rounding. */
export const V3_ROUNDING_PER_TAX_LINE = 1;
/** The placeholder ID of a shipping line the backfill creates. The row gets its ID on insert. */
export const IMPORTED_SHIPPING_LINE_ID = 'imported';

const DIFFERENCE_PARTS: Record<BackfillDifferenceKind, { type: string; description: string; sku: string }> = {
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

/**
 * 3.9 writes a tax amount together with its `taxBase`. An `amount` without one is an old custom
 * key that 3.9 ignores, so the backfill ignores it too (RFC OSS-1571, 9b).
 */
function readTaxLines(taxLines: TaxLine[] | null | undefined): TaxLine[] {
    const lines = taxLines ?? [];
    if (lines.some(t => (t as any).taxBase != null)) {
        return lines;
    }
    return lines.map(({ amount, ...rest }: any) => rest);
}

function lineInput(row: BackfillLineRow, quantity = row.quantity, adjustments = row.adjustments) {
    return {
        id: row.id,
        listPrice: row.listPrice,
        listPriceIncludesTax: row.listPriceIncludesTax,
        initialListPrice: row.initialListPrice,
        quantity,
        orderPlacedQuantity: row.orderPlacedQuantity,
        v3PlacedQuantityBasis: true,
        adjustments,
        taxLines: readTaxLines(row.taxLines),
        quotedLinePrice: row.quotedLinePrice ?? null,
        quotedQuantity: row.quotedQuantity ?? null,
    } as OrderLinePricingInput as unknown as OrderLine;
}

/** Splits `total` over parts by cumulative rounding on their quantities. */
function splitByQuantity(total: number, quantities: number[]): number[] {
    const all = quantities.reduce((t, q) => t + q, 0);
    let done = 0;
    let previous = 0;
    return quantities.map(q => {
        done += q;
        const next = all === 0 ? 0 : Math.round((total * done) / all);
        const share = next - previous;
        previous = next;
        return share;
    });
}

/**
 * The value of a line's cancelled units: the line at its placed quantity minus the line now, both
 * with v3's arithmetic. The 3.8 rescale left item promotions as totals for the current quantity,
 * so they are scaled back up for the placed line. A fully cancelled line kept its adjustments.
 */
function cancelledValue(row: BackfillLineRow, current: OrderLinePriceResult) {
    const placedQuantity = row.orderPlacedQuantity;
    const scale = row.quantity > 0 ? placedQuantity / row.quantity : 1;
    const adjustments = (row.adjustments ?? []).map(a =>
        a.type === AdjustmentType.PROMOTION ? { ...a, amount: a.amount * scale } : a,
    );
    const placed = priceLineFromRates(lineInput(row, placedQuantity, adjustments));
    const placedSnap = assembleOrderPriceSnapshot({
        lines: [placed],
        shippingLines: [],
        surcharges: [],
        promotions: [],
        status: 'final',
    }).lines[0];
    const currentSnap = assembleOrderPriceSnapshot({
        lines: [current],
        shippingLines: [],
        surcharges: [],
        promotions: [],
        status: 'final',
    }).lines[0];
    return {
        price: placedSnap.proratedLinePrice - currentSnap.proratedLinePrice,
        priceWithTax: placedSnap.proratedLinePriceWithTax - currentSnap.proratedLinePriceWithTax,
        linePrice: placed.linePrice - current.linePrice,
        linePriceWithTax: placed.linePriceWithTax - current.linePriceWithTax,
        adjustments: placed.adjustments.map((a, i) => ({
            ...a,
            amount: a.amount - (current.adjustments[i]?.amount ?? 0),
            amountWithTax: a.amountWithTax - (current.adjustments[i]?.amountWithTax ?? 0),
        })),
        taxLines: placed.taxLines.map((t, i) => ({
            ...t,
            amount: t.amount - (current.taxLines[i]?.amount ?? 0),
        })),
    };
}

/** A shipping line with no method, from an imported order's stored `shipping` and `shippingWithTax`. */
function importedShippingLine(order: BackfillOrderRow): ShippingLinePriceResult {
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
                          // With its base, the amount is authoritative, so a later run keeps the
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

/**
 * @description
 * The v4 snapshot of one v3 order, from its stored rows, with v3's arithmetic and no strategy
 * (RFC OSS-1571, 6.8). Every value is what v3 showed for the order.
 *
 * An imported order (`input.imported`, or a stored `shipping` with no shipping line) gets a shipping
 * line with no method from its stored `shipping` and `shippingWithTax`.
 *
 * When the parts don't add up to v3's stored `subTotal`, `subTotalWithTax`, `shipping` and
 * `shippingWithTax`, the difference goes into one surcharge with `source: 'intent'`, so the totals
 * stay as paid and a later run keeps it: "Imported order difference" on an imported order,
 * "v3 migration rounding" up to {@link V3_ROUNDING_PER_TAX_LINE} per tax line, otherwise
 * "v3 migration difference".
 */
export function backfillOrderSnapshot(input: BackfillOrderInput): BackfillOrderResult {
    const { order } = input;
    const imported =
        input.imported ??
        (input.shippingLines.length === 0 && (order.shipping !== 0 || order.shippingWithTax !== 0));
    const lines = input.lines.map(row => priceLineFromRates(lineInput(row)));
    const shippingLines = input.shippingLines.map(row =>
        priceShippingLineFromRates({
            id: row.id,
            listPrice: row.listPrice,
            listPriceIncludesTax: row.listPriceIncludesTax,
            adjustments: row.adjustments ?? [],
            taxLines: readTaxLines(row.taxLines),
        } as unknown as ShippingLine),
    );
    const createdShippingLine =
        imported && input.shippingLines.length === 0 && (order.shipping !== 0 || order.shippingWithTax !== 0)
            ? importedShippingLine(order)
            : undefined;
    if (createdShippingLine) {
        shippingLines.push(createdShippingLine);
    }
    const surcharges: SurchargePriceResult[] = input.surcharges.map(row => ({
        ...priceSurchargeFromRates({
            id: row.id,
            description: row.description,
            sku: row.sku,
            listPrice: row.listPrice,
            listPriceIncludesTax: row.listPriceIncludesTax,
            taxLines: readTaxLines(row.taxLines),
        } as unknown as Surcharge),
        source: 'intent' as const,
    }));
    const base = {
        lines,
        shippingLines,
        promotions: [],
        status: 'final' as const,
        meta: { source: imported ? 'v3-import' : 'v3-backfill' },
    };
    let snapshot = assembleOrderPriceSnapshot({ ...base, surcharges });
    const price = order.subTotal + order.shipping - snapshot.total;
    const priceWithTax = order.subTotalWithTax + order.shippingWithTax - snapshot.totalWithTax;
    let difference: BackfillDifference | undefined;
    if (price !== 0 || priceWithTax !== 0) {
        const shippingDiffers =
            order.shipping !== snapshot.shipping || order.shippingWithTax !== snapshot.shippingWithTax;
        const linesDiffer =
            order.subTotal !== snapshot.subTotal + snapshot.surchargeTotal ||
            order.subTotalWithTax !== snapshot.subTotalWithTax + snapshot.surchargeTotalWithTax;
        const cause = shippingDiffers && linesDiffer ? 'both' : shippingDiffers ? 'shipping' : 'lines';
        const limit = V3_ROUNDING_PER_TAX_LINE * Math.max(1, countTaxLines(snapshot));
        const kind: BackfillDifferenceKind = imported
            ? 'imported'
            : Math.max(Math.abs(price), Math.abs(priceWithTax)) <= limit
              ? 'rounding'
              : 'difference';
        difference = { kind, price, priceWithTax, cause };
        const part = DIFFERENCE_PARTS[kind];
        snapshot = assembleOrderPriceSnapshot({
            ...base,
            surcharges: [
                ...surcharges,
                {
                    // An intended amount: a later modification keeps it, where a `pricing` part
                    // would be dropped and the difference charged or refunded.
                    source: 'intent',
                    type: part.type,
                    description: part.description,
                    sku: part.sku,
                    price,
                    priceWithTax,
                    taxLines:
                        priceWithTax !== price
                            ? [{ description: part.description, taxRate: 0, amount: priceWithTax - price }]
                            : [],
                },
            ],
        });
    }

    // Cancellations: 3.9 rows are converted, and cancelled units without a row (before 3.9) get one.
    const cancellations: BackfillCancellationValue[] = [];
    let cancellationMismatches = 0;
    input.lines.forEach((row, index) => {
        const rows = input.cancellations.filter(c => String(c.orderLineId) === String(row.id));
        const rowQuantity = rows.reduce((t, c) => t + c.quantity, 0);
        const cancelledQuantity = Math.max(row.orderPlacedQuantity - row.quantity, rowQuantity);
        if (cancelledQuantity <= 0) {
            return;
        }
        const parts: Array<{ id?: string | number; quantity: number; row?: BackfillCancellationRow }> =
            rows.map(c => ({ id: c.id, quantity: c.quantity, row: c }));
        if (cancelledQuantity > rowQuantity) {
            parts.unshift({ quantity: cancelledQuantity - rowQuantity });
        }
        const value = cancelledValue(row, lines[index]);
        const quantities = parts.map(p => p.quantity);
        const split = (total: number) => splitByQuantity(total, quantities);
        const netShares = split(value.price);
        const grossShares = split(value.priceWithTax);
        const linePrice = split(value.linePrice);
        const linePriceWithTax = split(value.linePriceWithTax);
        const adjustments = value.adjustments.map(a => ({
            a,
            amount: split(a.amount),
            amountWithTax: split(a.amountWithTax),
        }));
        const taxLines = value.taxLines.map(t => ({ t, amount: split(t.amount) }));
        parts.forEach((part, i) => {
            if (
                part.row &&
                part.row.price != null &&
                (part.row.price !== netShares[i] || part.row.priceWithTax !== grossShares[i])
            ) {
                cancellationMismatches++;
            }
            cancellations.push({
                ...(part.id != null ? { id: part.id } : {}),
                orderLineId: row.id,
                quantity: part.quantity,
                price: netShares[i],
                priceWithTax: grossShares[i],
                linePrice: linePrice[i],
                linePriceWithTax: linePriceWithTax[i],
                adjustments: adjustments.map(x => ({
                    ...x.a,
                    amount: x.amount[i],
                    amountWithTax: x.amountWithTax[i],
                })),
                charges: [],
                taxLines: taxLines.map(x => ({ ...x.t, amount: x.amount[i] })),
            });
        });
    });

    const violations = validateOrderPriceSnapshot(snapshot)
        // The order-level discounts before sharing aren't stored in v3, so I6 has nothing to check.
        .filter(v => v.invariant !== 'I6')
        .map(v => `${v.invariant} ${v.part}`);
    return {
        snapshot,
        imported,
        importedShippingLine: createdShippingLine,
        difference,
        cancellations,
        cancellationMismatches,
        violations,
    };
}

/** The bucket of a difference, by its larger absolute amount, in minor units. */
export function differenceBucket(difference: { price: number; priceWithTax: number }): string {
    const d = Math.max(Math.abs(difference.price), Math.abs(difference.priceWithTax));
    return d <= 1 ? '1' : d <= 2 ? '2' : d <= 10 ? '3-10' : d <= 100 ? '11-100' : '>100';
}

// ---------------------------------------------------------------------------------------------
// The database side
// ---------------------------------------------------------------------------------------------

export interface OrderPricingBackfillOptions {
    /** Parallel workers, each with its own connection. Default 4. SQLite always uses 1. */
    workers?: number;
    /** Orders per chunk. Each chunk is one transaction. Default 500. */
    chunkSize?: number;
    /**
     * The backfill reads v3 adjustments as the 3.8 rescale left them. When the database has lines
     * that were partly cancelled before 3.8 (before the first `pricingUpdatedAt`), it can't tell
     * whether `rescaleOrderLinePromotionAdjustments()` ran, so it stops unless this is `true`.
     */
    v38RescaleRan?: boolean;
    /**
     * Whether an order was imported from another platform, for example
     * `order => order.customFields.isLegacyOrder`. An imported order without a shipping line gets one
     * with no method from its stored `shipping`, its difference goes into an "Imported order
     * difference" surcharge, and its `pricingMeta` is `{ source: 'v3-import' }`. Without this option,
     * an order with a stored `shipping` and no shipping line counts as imported.
     */
    isImportedOrder?: (order: { id: string | number; customFields: Record<string, unknown> }) => boolean;
    /**
     * Leave imported orders for later: their snapshot stays empty, so the v4 migration fills them.
     * For the plan B pre-backfill on a 3.9 server, whose `shipping_line.shippingMethodId` column
     * is still `NOT NULL`, so it can't create their shipping lines.
     */
    skipImportedOrders?: boolean;
    /** Stop after this many orders (for a sample). */
    limit?: number;
    /** Roll back every chunk after writing it (for the preview's sample). */
    rollback?: boolean;
    /** Compute but don't write (for the preview's full pass). */
    readOnly?: boolean;
    log?: (message: string) => void;
}

export interface OrderPricingBackfillResult {
    orders: number;
    lines: number;
    shippingLines: number;
    surcharges: number;
    cancellationLinesConverted: number;
    cancellationLinesCreated: number;
    cancellationMismatches: number;
    /** Imported orders, and the shipping lines created for them. */
    importedOrders: number;
    /** Imported orders left for the v4 migration, with `skipImportedOrders`. */
    importedOrdersSkipped: number;
    importedShippingLines: number;
    /** The orders with a difference surcharge, by kind: `rounding`, `difference`, `imported`. */
    differenceSurcharges: Record<BackfillDifferenceKind, number>;
    /** The same orders by kind and size in minor units, e.g. `rounding 1`, `difference >100`. */
    differenceBySize: Record<string, number>;
    /** The same orders by kind, cause and size, e.g. `imported lines 11-100`. */
    differenceByCause: Record<string, number>;
    /** The orders that get (or got) a difference surcharge. */
    differenceOrders: Array<{ orderId: string | number } & BackfillDifference>;
    /** The orders whose snapshot breaks an invariant, written as they are: v3 stored them so. */
    violationOrders: Array<{ orderId: string | number; violations: string[] }>;
    violations: Record<string, number>;
    seconds: number;
    msBreakdown: { select: number; read: number; compute: number; write: number };
}

function getColumnName(metadata: EntityMetadata, propertyName: string): string {
    const column =
        metadata.findColumnWithPropertyName(propertyName) ??
        metadata.findRelationWithPropertyPath(propertyName)?.joinColumns[0];
    if (!column) {
        throw new Error(`Could not find ${metadata.name}.${propertyName} column metadata.`);
    }
    return column.databaseName;
}

function discriminatorOf(metadata: EntityMetadata): string {
    const column = metadata.discriminatorColumn;
    if (!column) {
        throw new Error(`${metadata.name} has no discriminator column.`);
    }
    return column.databaseName;
}

class Tables {
    readonly esc: (name: string) => string;
    readonly isPostgres: boolean;
    readonly isSqlite: boolean;
    readonly order: EntityMetadata;
    readonly line: EntityMetadata;
    readonly shipping: EntityMetadata;
    readonly surcharge: EntityMetadata;
    readonly reference: EntityMetadata;
    readonly history: EntityMetadata;

    constructor(private queryRunner: QueryRunner) {
        const connection = queryRunner.connection;
        this.esc = (name: string) => connection.driver.escape(name);
        this.isPostgres = connection.options.type === 'postgres';
        this.isSqlite = ['sqlite', 'sqljs', 'better-sqlite3'].includes(connection.options.type);
        const e = coreEntitiesMap;
        this.order = connection.getMetadata(e.Order);
        this.line = connection.getMetadata(e.OrderLine);
        this.shipping = connection.getMetadata(e.ShippingLine);
        this.surcharge = connection.getMetadata(e.Surcharge);
        this.reference = connection.getMetadata(e.OrderLineReference);
        this.history = connection.getMetadata(e.HistoryEntry);
    }

    table(metadata: EntityMetadata) {
        return metadata.tablePath.split('.').map(this.esc).join('.');
    }

    col(metadata: EntityMetadata, propertyName: string) {
        return this.esc(getColumnName(metadata, propertyName));
    }

    param(index: number) {
        return this.queryRunner.connection.driver.createParameter('p', index);
    }

    /** A Postgres cast, so an untyped parameter in a CASE takes the column's type. */
    cast(metadata: EntityMetadata, propertyName: string) {
        if (!this.isPostgres) {
            return '';
        }
        const column = metadata.findColumnWithPropertyName(propertyName);
        const type = column ? this.queryRunner.connection.driver.normalizeType(column) : 'text';
        return `::${type === 'simple-json' ? 'text' : type}`;
    }
}

/** Parses a value that a driver returns as a string (bigint, simple-json). */
const num = (value: unknown) => (value == null ? null : Number(value));
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : (value ?? []));

async function batchUpdate(
    qr: QueryRunner,
    t: Tables,
    metadata: EntityMetadata,
    properties: string[],
    rows: Array<{ id: string | number; values: unknown[] }>,
    batchSize = 500,
) {
    const idColumn = t.col(metadata, 'id');
    if (t.isPostgres) {
        // One UPDATE ... FROM (VALUES ...) per batch: a join on the ID, where a CASE per column
        // costs a comparison per row and WHEN.
        const casts = [t.cast(metadata, 'id'), ...properties.map(property => t.cast(metadata, property))];
        const names = ['id', ...properties.map((_, k) => `c${k}`)];
        for (let offset = 0; offset < rows.length; offset += 1000) {
            const batch = rows.slice(offset, offset + 1000);
            const params: unknown[] = [];
            const tuples = batch.map(
                row =>
                    `(${[row.id, ...row.values]
                        .map((value, k) => `${t.param(params.push(value) - 1)}${casts[k]}`)
                        .join(', ')})`,
            );
            const sets = properties.map((property, k) => `${t.col(metadata, property)} = v.${names[k + 1]}`);
            await qr.query(
                `UPDATE ${t.table(metadata)} AS x SET ${sets.join(', ')}
                 FROM (VALUES ${tuples.join(', ')}) AS v(${names.join(', ')})
                 WHERE x.${idColumn} = v.id`,
                params,
            );
        }
        return;
    }
    for (let offset = 0; offset < rows.length; offset += batchSize) {
        const batch = rows.slice(offset, offset + batchSize);
        const params: unknown[] = [];
        const p = (value: unknown) => t.param(params.push(value) - 1);
        const sets = properties.map((property, k) => {
            const cast = t.cast(metadata, property);
            const whens = batch.map(row => `WHEN ${p(row.id)} THEN ${p(row.values[k])}${cast}`).join(' ');
            return `${t.col(metadata, property)} = CASE ${idColumn} ${whens} END`;
        });
        const ids = batch.map(row => p(row.id)).join(', ');
        await qr.query(
            `UPDATE ${t.table(metadata)} SET ${sets.join(', ')} WHERE ${idColumn} IN (${ids})`,
            params,
        );
    }
}

async function batchInsert(
    qr: QueryRunner,
    t: Tables,
    metadata: EntityMetadata,
    columns: string[],
    rows: unknown[][],
) {
    if (!rows.length) {
        return;
    }
    const params: unknown[] = [];
    const tuples = rows.map(row => `(${row.map(value => t.param(params.push(value) - 1)).join(', ')})`);
    await qr.query(
        `INSERT INTO ${t.table(metadata)} (${columns.map(c => t.esc(c)).join(', ')}) VALUES ${tuples.join(', ')}`,
        params,
    );
}

/**
 * The 3.8 rescale (`rescaleOrderLinePromotionAdjustments`) fixed lines that a pre-3.8
 * cancellation reduced without rescaling their item promotions. The data can't show whether it
 * ran, so the backfill stops when such lines exist, unless the caller says it ran.
 */
async function assertRescaleRan(qr: QueryRunner, t: Tables, options: OrderPricingBackfillOptions) {
    if (options.v38RescaleRan) {
        return;
    }
    const l = (p: string) => `ol.${t.col(t.line, p)}`;
    const h = (p: string) => `h.${t.col(t.history, p)}`;
    const hasPricingUpdatedAt = await qr.hasColumn(
        t.order.tablePath,
        getColumnName(t.order, 'pricingUpdatedAt'),
    );
    const [cutoff] = hasPricingUpdatedAt
        ? await qr.query(
              `SELECT MIN(${t.col(t.order, 'pricingUpdatedAt')}) AS ${t.esc('cutoff')} FROM ${t.table(t.order)}`,
          )
        : [{ cutoff: null }];
    const params: unknown[] = [HistoryEntryType.ORDER_CANCELLATION];
    const before =
        cutoff?.cutoff != null ? `AND ${h('createdAt')} < ${t.param(params.push(cutoff.cutoff) - 1)}` : '';
    const [row] = await qr.query(
        `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(t.line)} ol
         WHERE ${l('quantity')} > 0 AND ${l('quantity')} < ${l('orderPlacedQuantity')}
           AND ${l('adjustments')} LIKE '%PROMOTION%'
           AND EXISTS (SELECT 1 FROM ${t.table(t.history)} h
               WHERE ${h('order')} = ${l('order')} AND ${h('type')} = ${t.param(0)} ${before})`,
        params,
    );
    const count = Number(row?.count ?? 0);
    if (count > 0) {
        throw new Error(
            `${count} order line(s) were partly cancelled before Vendure 3.8. The v4 order pricing backfill ` +
                'reads their promotions as the 3.8 rescale left them. Run rescaleOrderLinePromotionAdjustments() ' +
                'in the 3.8 upgrade first. If it ran, pass { v38RescaleRan: true }.',
        );
    }
}

interface ChunkStats {
    result: OrderPricingBackfillResult;
    hasQuotes: boolean;
    hasCancellationLines: boolean;
    /** The database type of money columns, for the Postgres casts. */
    moneyType: string;
}

async function processChunk(
    qr: QueryRunner,
    t: Tables,
    orderRows: any[],
    options: OrderPricingBackfillOptions,
    stats: ChunkStats,
) {
    const r = stats.result;
    const ids = orderRows.map(o => o.id);
    const inList = (values: unknown[], into: unknown[]) =>
        values.map(v => t.param(into.push(v) - 1)).join(', ');
    let s = Date.now();
    const lineCols = [
        'id',
        'order',
        'listPrice',
        'listPriceIncludesTax',
        'initialListPrice',
        'quantity',
        'orderPlacedQuantity',
        'adjustments',
        'taxLines',
        ...(stats.hasQuotes ? ['quotedLinePrice', 'quotedQuantity'] : []),
    ];
    const select = (metadata: EntityMetadata, cols: string[]) =>
        cols.map(c => `${t.col(metadata, c)} AS ${t.esc(c)}`).join(', ');
    let params: unknown[] = [];
    const lines: any[] = ids.length
        ? await qr.query(
              `SELECT ${select(t.line, lineCols)} FROM ${t.table(t.line)} WHERE ${t.col(t.line, 'order')} IN (${inList(ids, params)})`,
              params,
          )
        : [];
    params = [];
    const shippingLines: any[] = await qr.query(
        `SELECT ${select(t.shipping, ['id', 'order', 'listPrice', 'listPriceIncludesTax', 'adjustments', 'taxLines'])}
         FROM ${t.table(t.shipping)} WHERE ${t.col(t.shipping, 'order')} IN (${inList(ids, params)})`,
        params,
    );
    params = [];
    const surcharges: any[] = await qr.query(
        `SELECT ${select(t.surcharge, ['id', 'order', 'description', 'sku', 'listPrice', 'listPriceIncludesTax', 'taxLines'])}
         FROM ${t.table(t.surcharge)} WHERE ${t.col(t.surcharge, 'order')} IN (${inList(ids, params)})`,
        params,
    );
    let cancellationRows: any[] = [];
    if (stats.hasCancellationLines && lines.length) {
        params = [];
        const discriminator = discriminatorOf(t.reference);
        cancellationRows = await qr.query(
            `SELECT ${t.col(t.reference, 'id')} AS ${t.esc('id')}, ${t.col(t.reference, 'orderLine')} AS ${t.esc('orderLineId')},
                    ${t.col(t.reference, 'quantity')} AS ${t.esc('quantity')}, ${t.esc('price')} AS ${t.esc('price')},
                    ${t.esc('priceWithTax')} AS ${t.esc('priceWithTax')}
             FROM ${t.table(t.reference)}
             WHERE ${t.esc(discriminator)} = ${t.param(params.push('CancellationLine') - 1)}
               AND ${t.col(t.reference, 'orderLine')} IN (${inList(
                   lines.map(l => l.id),
                   params,
               )})`,
            params,
        );
    }
    r.msBreakdown.read += Date.now() - s;

    s = Date.now();
    const byOrder = new Map<string, BackfillOrderInput>();
    for (const o of orderRows) {
        byOrder.set(String(o.id), {
            order: {
                id: o.id,
                subTotal: Number(o.subTotal),
                subTotalWithTax: Number(o.subTotalWithTax),
                shipping: Number(o.shipping),
                shippingWithTax: Number(o.shippingWithTax),
            },
            lines: [],
            shippingLines: [],
            surcharges: [],
            cancellations: [],
            imported: options.isImportedOrder
                ? options.isImportedOrder({ id: o.id, customFields: o.customFields ?? {} })
                : undefined,
        });
    }
    const orderOfLine = new Map<string, BackfillOrderInput>();
    for (const l of lines) {
        const input = byOrder.get(String(l.order));
        if (!input) continue;
        orderOfLine.set(String(l.id), input);
        input.lines.push({
            id: l.id,
            listPrice: Number(l.listPrice),
            listPriceIncludesTax: !!l.listPriceIncludesTax,
            initialListPrice: num(l.initialListPrice),
            quantity: Number(l.quantity),
            orderPlacedQuantity: Number(l.orderPlacedQuantity ?? 0),
            adjustments: json(l.adjustments),
            taxLines: json(l.taxLines),
            quotedLinePrice: num(l.quotedLinePrice),
            quotedQuantity: num(l.quotedQuantity),
        });
    }
    for (const sl of shippingLines) {
        byOrder.get(String(sl.order))?.shippingLines.push({
            id: sl.id,
            listPrice: Number(sl.listPrice),
            listPriceIncludesTax: !!sl.listPriceIncludesTax,
            adjustments: json(sl.adjustments),
            taxLines: json(sl.taxLines),
        });
    }
    for (const sc of surcharges) {
        byOrder.get(String(sc.order))?.surcharges.push({
            id: sc.id,
            description: sc.description,
            sku: sc.sku,
            listPrice: Number(sc.listPrice),
            listPriceIncludesTax: !!sc.listPriceIncludesTax,
            taxLines: json(sc.taxLines),
        });
    }
    for (const c of cancellationRows) {
        orderOfLine.get(String(c.orderLineId))?.cancellations.push({
            id: c.id,
            orderLineId: c.orderLineId,
            quantity: Number(c.quantity),
            price: num(c.price),
            priceWithTax: num(c.priceWithTax),
        });
    }

    const results = [...byOrder.values()]
        .map(input => ({ input, out: backfillOrderSnapshot(input) }))
        .filter(({ out }) => {
            if (options.skipImportedOrders && out.imported) {
                r.importedOrdersSkipped++;
                return false;
            }
            return true;
        });
    for (const { input, out } of results) {
        r.orders++;
        r.lines += input.lines.length;
        r.shippingLines += input.shippingLines.length;
        r.surcharges += input.surcharges.length;
        r.cancellationMismatches += out.cancellationMismatches;
        for (const c of out.cancellations) {
            if (c.id != null) r.cancellationLinesConverted++;
            else r.cancellationLinesCreated++;
        }
        if (out.imported) r.importedOrders++;
        if (out.importedShippingLine) r.importedShippingLines++;
        if (out.difference) {
            const d = out.difference;
            const bucket = differenceBucket(d);
            r.differenceSurcharges[d.kind]++;
            r.differenceBySize[`${d.kind} ${bucket}`] = (r.differenceBySize[`${d.kind} ${bucket}`] ?? 0) + 1;
            const causeKey = `${d.kind} ${d.cause} ${bucket}`;
            r.differenceByCause[causeKey] = (r.differenceByCause[causeKey] ?? 0) + 1;
            r.differenceOrders.push({ orderId: input.order.id, ...d });
        }
        if (out.violations.length) {
            r.violationOrders.push({ orderId: input.order.id, violations: out.violations });
        }
        for (const v of out.violations) {
            // "I7 OrderLine": the invariant and the kind of part.
            const key = v.split(':')[0];
            r.violations[key] = (r.violations[key] ?? 0) + 1;
        }
    }
    r.msBreakdown.compute += Date.now() - s;
    if (options.readOnly) {
        return;
    }

    s = Date.now();
    const lineSnapshots = results.flatMap(({ out }) => out.snapshot.lines);
    await batchUpdate(
        qr,
        t,
        t.line,
        [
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
            'unitPriceChangeSinceAdded',
            'unitPriceWithTaxChangeSinceAdded',
            'adjustments',
            'charges',
            'taxLines',
        ],
        lineSnapshots.map(l => ({
            id: l.orderLineId,
            values: [
                l.linePrice,
                l.linePriceWithTax,
                l.discountedLinePrice,
                l.discountedLinePriceWithTax,
                l.proratedLinePrice,
                l.proratedLinePriceWithTax,
                l.unitPrice,
                l.unitPriceWithTax,
                l.discountedUnitPrice,
                l.discountedUnitPriceWithTax,
                l.proratedUnitPrice,
                l.proratedUnitPriceWithTax,
                l.unitPriceChangeSinceAdded ?? 0,
                l.unitPriceWithTaxChangeSinceAdded ?? 0,
                JSON.stringify(l.adjustments),
                JSON.stringify(l.charges),
                JSON.stringify(l.taxLines),
            ],
        })),
    );
    await batchUpdate(
        qr,
        t,
        t.shipping,
        [
            'price',
            'priceWithTax',
            'discountedPrice',
            'discountedPriceWithTax',
            'adjustments',
            'charges',
            'taxLines',
        ],
        results
            .flatMap(({ out }) => out.snapshot.shippingLines)
            .filter(sl => sl.shippingLineId !== IMPORTED_SHIPPING_LINE_ID)
            .map(sl => ({
                id: sl.shippingLineId,
                values: [
                    sl.price,
                    sl.priceWithTax,
                    sl.discountedPrice,
                    sl.discountedPriceWithTax,
                    JSON.stringify(sl.discounts),
                    '[]',
                    JSON.stringify(sl.taxLines),
                ],
            })),
    );
    const shippingColumns = [
        'order',
        'shippingMethod',
        'listPrice',
        'listPriceIncludesTax',
        'adjustments',
        'taxLines',
        'charges',
        'price',
        'priceWithTax',
        'discountedPrice',
        'discountedPriceWithTax',
    ];
    await batchInsert(
        qr,
        t,
        t.shipping,
        shippingColumns.map(c => getColumnName(t.shipping, c)),
        results.flatMap(({ input, out }) => {
            const sl = out.importedShippingLine;
            return sl
                ? [
                      [
                          input.order.id,
                          null,
                          sl.price,
                          t.isPostgres ? false : 0,
                          '[]',
                          JSON.stringify(sl.taxLines),
                          '[]',
                          sl.price,
                          sl.priceWithTax,
                          sl.price,
                          sl.priceWithTax,
                      ],
                  ]
                : [];
        }),
    );
    const intentSurcharges = results.flatMap(({ out }) =>
        out.snapshot.surcharges.filter(sc => sc.surchargeId != null),
    );
    await batchUpdate(
        qr,
        t,
        t.surcharge,
        ['type', 'source', 'price', 'priceWithTax', 'taxLines'],
        intentSurcharges.map(sc => ({
            id: sc.surchargeId as string | number,
            values: [sc.type, 'intent', sc.price, sc.priceWithTax, JSON.stringify(sc.taxLines)],
        })),
    );
    await batchInsert(
        qr,
        t,
        t.surcharge,
        [
            'description',
            'listPrice',
            'listPriceIncludesTax',
            'sku',
            'taxLines',
            'type',
            'source',
            'price',
            'priceWithTax',
            'order',
        ].map(c => getColumnName(t.surcharge, c)),
        results.flatMap(({ input, out }) =>
            out.snapshot.surcharges
                .filter(sc => sc.surchargeId == null)
                .map(sc => [
                    sc.description,
                    sc.price,
                    t.isPostgres ? false : 0,
                    sc.sku,
                    JSON.stringify(sc.taxLines),
                    sc.type,
                    'intent',
                    sc.price,
                    sc.priceWithTax,
                    input.order.id,
                ]),
        ),
    );
    const cancellations = results.flatMap(({ out }) => out.cancellations);
    const cancellationValues = (c: BackfillCancellationValue) => [
        c.price,
        c.priceWithTax,
        c.linePrice,
        c.linePriceWithTax,
        JSON.stringify(c.adjustments),
        JSON.stringify(c.charges),
        JSON.stringify(c.taxLines),
    ];
    if (stats.hasCancellationLines) {
        const ref = t.reference;
        // CancellationLine's columns are in the parent table, by their database names.
        const refCol = (c: string) => t.esc(c);
        const sets = [
            'price',
            'priceWithTax',
            'linePrice',
            'linePriceWithTax',
            'adjustments',
            'charges',
            'taxLines',
        ];
        const existing = cancellations.filter(c => c.id != null);
        for (let offset = 0; offset < existing.length; offset += 200) {
            const batch = existing.slice(offset, offset + 200);
            const ps: unknown[] = [];
            const p = (v: unknown) => t.param(ps.push(v) - 1);
            const cast = (k: number) => (t.isPostgres ? (k >= 4 ? '::text' : `::${stats.moneyType}`) : '');
            const assignments = sets.map(
                (c, k) =>
                    `${refCol(c)} = CASE ${t.col(ref, 'id')} ${batch
                        .map(b => `WHEN ${p(b.id)} THEN ${p(cancellationValues(b)[k])}${cast(k)}`)
                        .join(' ')} END`,
            );
            await qr.query(
                `UPDATE ${t.table(ref)} SET ${assignments.join(', ')} WHERE ${t.col(ref, 'id')} IN (${batch
                    .map(b => p(b.id))
                    .join(', ')})`,
                ps,
            );
        }
        const discriminator = discriminatorOf(ref);
        await batchInsert(
            qr,
            t,
            ref,
            [discriminator, getColumnName(ref, 'orderLine'), getColumnName(ref, 'quantity'), ...sets],
            cancellations
                .filter(c => c.id == null)
                .map(c => ['CancellationLine', c.orderLineId, c.quantity, ...cancellationValues(c)]),
        );
    }
    await batchUpdate(
        qr,
        t,
        t.order,
        [
            'subTotal',
            'subTotalWithTax',
            'shipping',
            'shippingWithTax',
            'surchargeTotal',
            'surchargeTotalWithTax',
            'total',
            'totalWithTax',
            'pricingStatus',
            'pricingMeta',
            'taxSummary',
        ],
        results.map(({ input, out }) => ({
            id: input.order.id,
            values: [
                out.snapshot.subTotal,
                out.snapshot.subTotalWithTax,
                out.snapshot.shipping,
                out.snapshot.shippingWithTax,
                out.snapshot.surchargeTotal,
                out.snapshot.surchargeTotalWithTax,
                out.snapshot.total,
                out.snapshot.totalWithTax,
                'final',
                JSON.stringify(out.snapshot.meta),
                JSON.stringify(out.snapshot.taxSummary),
            ],
        })),
    );
    r.msBreakdown.write += Date.now() - s;
}

function emptyResult(): OrderPricingBackfillResult {
    return {
        orders: 0,
        lines: 0,
        shippingLines: 0,
        surcharges: 0,
        cancellationLinesConverted: 0,
        cancellationLinesCreated: 0,
        cancellationMismatches: 0,
        importedOrders: 0,
        importedOrdersSkipped: 0,
        importedShippingLines: 0,
        differenceSurcharges: { rounding: 0, difference: 0, imported: 0 },
        differenceBySize: {},
        differenceByCause: {},
        differenceOrders: [],
        violationOrders: [],
        violations: {},
        seconds: 0,
        msBreakdown: { select: 0, read: 0, compute: 0, write: 0 },
    };
}

async function runWorkers(
    queryRunner: QueryRunner,
    options: OrderPricingBackfillOptions,
): Promise<OrderPricingBackfillResult> {
    const t = new Tables(queryRunner);
    const workers = t.isSqlite ? 1 : Math.max(1, options.workers ?? 4);
    const chunkSize = options.chunkSize ?? 500;
    const nested = queryRunner.isTransactionActive;
    if (nested && workers > 1) {
        throw new Error(
            'backfillOrderPricingSnapshot() runs in parallel on its own connections, so it cannot run inside ' +
                "the migration's transaction. Call it from a migration with `transaction = false`, or pass { workers: 1 }.",
        );
    }
    await assertRescaleRan(queryRunner, t, options);
    const hasQuotes = await queryRunner.hasColumn(t.line.tablePath, 'quotedLinePrice');
    const hasCancellationLines = await queryRunner.hasColumn(t.reference.tablePath, 'linePrice');
    const moneyColumn = t.line.findColumnWithPropertyName('listPrice');
    const moneyType = moneyColumn ? queryRunner.connection.driver.normalizeType(moneyColumn) : 'integer';
    // The order's custom fields, for `isImportedOrder`, hydrated as TypeORM would.
    const customFieldColumns = options.isImportedOrder
        ? t.order.columns.filter(c => c.embeddedMetadata?.propertyName === 'customFields')
        : [];
    const customFieldSelect = customFieldColumns
        .map((c, k) => `, ${t.esc(c.databaseName)} AS ${t.esc(`cf${k}`)}`)
        .join('');
    const withCustomFields = (row: any) => {
        row.customFields = Object.fromEntries(
            customFieldColumns.map((c, k) => [
                c.propertyName,
                queryRunner.connection.driver.prepareHydratedValue(row[`cf${k}`], c),
            ]),
        );
        return row;
    };
    const start = Date.now();
    const results = await Promise.all(
        Array.from({ length: workers }, async (_, w) => {
            const qr = workers === 1 ? queryRunner : queryRunner.connection.createQueryRunner();
            const stats: ChunkStats = { result: emptyResult(), hasQuotes, hasCancellationLines, moneyType };
            const limit = options.limit ? Math.ceil(options.limit / workers) : Infinity;
            let lastId: string | number = 0;
            try {
                while (stats.result.orders < limit) {
                    const s = Date.now();
                    const params: unknown[] = [];
                    const p = (v: unknown) => t.param(params.push(v) - 1);
                    const id = t.col(t.order, 'id');
                    // Resumable: an order is done once its `total` is stored. A read-only or rolled-back
                    // pass pages on the ID instead.
                    const orderRows: any[] = await qr.query(
                        `SELECT ${id} AS ${t.esc('id')}, ${t.col(t.order, 'subTotal')} AS ${t.esc('subTotal')},
                                ${t.col(t.order, 'subTotalWithTax')} AS ${t.esc('subTotalWithTax')},
                                ${t.col(t.order, 'shipping')} AS ${t.esc('shipping')},
                                ${t.col(t.order, 'shippingWithTax')} AS ${t.esc('shippingWithTax')}${customFieldSelect}
                         FROM ${t.table(t.order)}
                         WHERE ${t.col(t.order, 'total')} IS NULL AND ${id} > ${p(lastId)}
                           ${workers > 1 ? `AND (${id} % ${p(workers)}) = ${p(w)}` : ''}
                         ORDER BY ${id} LIMIT ${p(Math.min(chunkSize, limit - stats.result.orders))}`,
                        params,
                    );
                    if (customFieldColumns.length) orderRows.forEach(withCustomFields);
                    stats.result.msBreakdown.select += Date.now() - s;
                    if (!orderRows.length) {
                        break;
                    }
                    lastId = orderRows[orderRows.length - 1].id;
                    const own = !nested && !options.readOnly;
                    if (own) await qr.startTransaction();
                    try {
                        await processChunk(qr, t, orderRows, options, stats);
                        if (own) {
                            if (options.rollback) await qr.rollbackTransaction();
                            else await qr.commitTransaction();
                        }
                    } catch (e) {
                        if (own) await qr.rollbackTransaction();
                        throw e;
                    }
                    options.log?.(`worker ${w}: ${stats.result.orders} orders`);
                }
            } finally {
                if (qr !== queryRunner) await qr.release();
            }
            return stats.result;
        }),
    );
    const total = emptyResult();
    for (const r of results) {
        for (const k of [
            'orders',
            'lines',
            'shippingLines',
            'surcharges',
            'cancellationLinesConverted',
            'cancellationLinesCreated',
            'cancellationMismatches',
            'importedOrders',
            'importedOrdersSkipped',
            'importedShippingLines',
        ] as const) {
            total[k] += r[k];
        }
        for (const k of Object.keys(total.differenceSurcharges) as BackfillDifferenceKind[]) {
            total.differenceSurcharges[k] += r.differenceSurcharges[k];
        }
        for (const key of ['differenceBySize', 'differenceByCause', 'violations'] as const) {
            for (const [k, v] of Object.entries(r[key])) {
                total[key][k] = (total[key][k] ?? 0) + v;
            }
        }
        // Loops, not push(...): the lists can hold hundreds of thousands of orders.
        for (const o of r.differenceOrders) total.differenceOrders.push(o);
        for (const o of r.violationOrders) total.violationOrders.push(o);
        for (const k of Object.keys(total.msBreakdown) as Array<keyof typeof total.msBreakdown>) {
            total.msBreakdown[k] += r.msBreakdown[k];
        }
    }
    total.seconds = (Date.now() - start) / 1000;
    return total;
}

/**
 * @description
 * Fills the v4 order pricing snapshot (RFC OSS-1571, 6.1) of every order whose `total` is still
 * null, with v3's arithmetic on the stored inputs. No pricing strategy is called (6.8):
 *
 * - every value written is what v3 showed for the order, including 3.9's quotes and tax amounts
 * - an imported order (see `isImportedOrder`) without a shipping line gets one with no method,
 *   from its stored `shipping` and `shippingWithTax`
 * - a difference from v3's stored `subTotal`, `subTotalWithTax`, `shipping` and `shippingWithTax`
 *   goes into one surcharge with `source: 'intent'`, so no paid total changes and a later
 *   modification keeps it: "Imported order difference" on an imported order, "v3 migration
 *   rounding" up to 1 minor unit per tax line, otherwise "v3 migration difference"
 * - `subTotal` becomes the lines only; `total` and `totalWithTax` keep v3's values
 * - backfilled orders are `final`, with `pricingMeta: { source: 'v3-backfill' }`, or
 *   `{ source: 'v3-import' }` for an imported order
 * - an order whose stored values break an invariant is written as it is, and counted
 * - 3.9 `CancellationLine` rows are converted, and cancelled units without a row (before 3.9) get
 *   one, derived from the line with cumulative rounding (6.4)
 *
 * It runs in chunks of `chunkSize` orders, one transaction each, on `workers` parallel connections
 * (4 by default), and can be stopped and run again. With more than one worker it can't run inside
 * the migration's transaction: call it from a migration with `transaction = false`.
 *
 * ```ts
 * export class V4OrderPricingBackfill1234567890 implements MigrationInterface {
 *     transaction = false as const;
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await backfillOrderPricingSnapshot(queryRunner);
 *     }
 *     public async down(queryRunner: QueryRunner): Promise<any> {}
 * }
 * ```
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export async function backfillOrderPricingSnapshot(
    queryRunner: QueryRunner,
    options: OrderPricingBackfillOptions = {},
): Promise<OrderPricingBackfillResult> {
    const result = await runWorkers(queryRunner, { ...options, readOnly: false });
    const d = result.differenceSurcharges;
    console.log(
        `Backfilled the pricing snapshot of ${result.orders} order(s) in ${result.seconds.toFixed(1)} s: ` +
            `${result.importedOrders} imported (${result.importedShippingLines} shipping line(s) created), ` +
            `${d.rounding} "${V3_MIGRATION_ROUNDING}", ${d.difference} "${V3_MIGRATION_DIFFERENCE}" and ` +
            `${d.imported} "${IMPORTED_ORDER_DIFFERENCE}" surcharge(s), ` +
            `${result.cancellationLinesConverted + result.cancellationLinesCreated} CancellationLine row(s), ` +
            `${result.violationOrders.length} order(s) with an invariant violation.`,
    );
    return result;
}

export interface OrderPricingBackfillPreview {
    /** Orders whose snapshot is still empty. */
    ordersToBackfill: number;
    /** Imported orders, and the shipping lines the backfill would create for them. */
    importedOrders: number;
    importedShippingLines: number;
    /** The orders that would get a difference surcharge, by kind, size and cause, and each order. */
    differenceSurcharges: OrderPricingBackfillResult['differenceSurcharges'];
    differenceBySize: Record<string, number>;
    differenceByCause: Record<string, number>;
    differenceOrders: OrderPricingBackfillResult['differenceOrders'];
    /** Invariant violations by invariant and part, and each order with its violations. */
    violations: Record<string, number>;
    violationOrders: OrderPricingBackfillResult['violationOrders'];
    cancellationLines: { converted: number; created: number };
    /** The sample the estimate is measured on: written and rolled back. */
    sample: { orders: number; seconds: number; workers: number };
    estimatedSeconds: number;
    /** The full read-only pass that found the orders above. */
    readOnlyPassSeconds: number;
}

/**
 * @description
 * Reports what {@link backfillOrderPricingSnapshot} would do, before anything is written: the
 * number of orders, the imported orders, the orders that would get a difference surcharge ("v3
 * migration rounding", "v3 migration difference" or "Imported order difference") and the orders
 * whose stored values break an invariant. It also writes a sample of orders, rolls it back, and
 * estimates the downtime from it (RFC OSS-1571, 6.8). Run it on a copy of production.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export async function previewOrderPricingBackfill(
    queryRunner: QueryRunner,
    options: OrderPricingBackfillOptions & { sampleOrders?: number } = {},
): Promise<OrderPricingBackfillPreview> {
    const t = new Tables(queryRunner);
    const [row] = await queryRunner.query(
        `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(t.order)} WHERE ${t.col(t.order, 'total')} IS NULL`,
    );
    const ordersToBackfill = Number(row?.count ?? 0);
    const full = await runWorkers(queryRunner, { ...options, readOnly: true, limit: undefined });
    const sampleOrders = Math.min(options.sampleOrders ?? 20000, ordersToBackfill);
    const sample = await runWorkers(queryRunner, { ...options, rollback: true, limit: sampleOrders });
    const workers = t.isSqlite ? 1 : Math.max(1, options.workers ?? 4);
    return {
        ordersToBackfill,
        importedOrders: full.importedOrders,
        importedShippingLines: full.importedShippingLines,
        differenceSurcharges: full.differenceSurcharges,
        differenceBySize: full.differenceBySize,
        differenceByCause: full.differenceByCause,
        differenceOrders: full.differenceOrders,
        violations: full.violations,
        violationOrders: full.violationOrders,
        cancellationLines: {
            converted: full.cancellationLinesConverted,
            created: full.cancellationLinesCreated,
        },
        sample: { orders: sample.orders, seconds: sample.seconds, workers },
        estimatedSeconds: sample.orders ? (ordersToBackfill * sample.seconds) / sample.orders : 0,
        readOnlyPassSeconds: full.seconds,
    };
}
