import { Adjustment, HistoryEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { compareIds } from '@vendure/common/lib/shared-utils';
import { EntityMetadata, QueryRunner, Table } from 'typeorm';

import { StoredTaxLine } from '../common/tax-utils';
import { Logger } from '../config/logger/vendure-logger';
import { isPostgresDatabase } from '../connection/database-type';

import {
    backfillV3Order,
    IMPORTED_ORDER_DIFFERENCE,
    IMPORTED_SHIPPING_LINE_ID,
    V3_BACKFILL_SURCHARGE_SKUS,
    V3_MIGRATION_DIFFERENCE,
    V3_MIGRATION_ROUNDING,
    V3BackfillDifference,
    V3BackfillDifferenceKind,
    V3LineCancellation,
    V3OrderLineRow,
    V3OrderRows,
    v4ColumnValues,
    v4DetachedOrderLineValues,
    v4DetachedShippingLineValues,
    v4DetachedSurchargeValues,
    V4OrderBackfill,
} from './v4_0_order_pricing_backfill_order';
import { BackfillTables, json, num } from './v4_0_order_pricing_backfill_tables';
import { V4_ORDER_PRICING_SNAPSHOT_COLUMNS } from './v4_0_order_pricing_snapshot_columns';
import { readAsInstants } from './v4_0_timestamptz_preview';

// The database runner of the v4 order pricing backfill (OSS-1833). The per-order conversion is
// in v4_0_order_pricing_backfill_order.ts.

/**
 * The row of the `v4_upgrade_state` table that holds the high-water mark of the order pricing
 * backfill that `@vendure/v4-upgrade-plugin` runs on 3.x.
 */
const UPGRADE_STATE_TABLE = 'v4_upgrade_state';
const UPGRADE_STATE_KEY = 'orderPricingBackfill';

/**
 * @description
 * The options of {@link backfillOrderPricingSnapshot} and {@link previewOrderPricingBackfill}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderPricingBackfillOptions {
    /**
     * @description
     * Parallel workers, each with its own connection and its own range of order IDs. SQLite
     * always uses 1. More than 1 needs window functions (`NTILE`): MySQL 8, MariaDB 10.2 or later.
     *
     * @default 4
     */
    workers?: number;
    /**
     * @description
     * Orders per chunk. Each chunk is one transaction.
     *
     * @default 500
     */
    chunkSize?: number;
    /**
     * @description
     * Whether the Vendure 3.8 migration `rescaleOrderLinePromotionAdjustments()` ran on this
     * database. It rescaled the item promotions of lines that were partly cancelled before 3.8;
     * when it didn't run, the backfill rescales them as it would have. Such a line looks the same
     * either way, so when the database has one, the backfill stops unless this is set, to `true`
     * or `false`. On a shop that never ran 3.8, pass `false`.
     *
     * The backfill takes it as `false` without asking only when the database has no
     * `pricingUpdatedAt` column, which v3.8 added. The v4 schema migration adds that column too,
     * so this holds only when the backfill runs before it.
     */
    v38RescaleRan?: boolean;
    /**
     * @description
     * The `ambiguousOrderLineQuantityBases` that were given to
     * `rescaleOrderLinePromotionAdjustments()`, by OrderLine ID, if any.
     */
    v38AmbiguousOrderLineQuantityBases?: Readonly<Record<string, number>>;
    /**
     * @description
     * When the shop moved to Vendure 3.8. From then on, a cancellation rescaled the item
     * promotions of its line. Without it, the backfill takes the earliest `pricingUpdatedAt`,
     * which v3.8 added and sets on each pricing run. That can be later than the upgrade, because a
     * repricing overwrites it and deleted orders take theirs with them, so pass this when the
     * date is known. The result reports the time used.
     */
    v38UpgradedAt?: Date;
    /**
     * @description
     * Whether an order was imported from another platform, for example
     * `order => order.customFields.isLegacyOrder`. The custom fields are as TypeORM reads them,
     * except that a boolean is a boolean on every database. An imported order without a shipping line gets
     * one with no ShippingMethod, from its stored `shipping` and `shippingWithTax`. Any difference
     * from its stored totals goes into an "Imported order difference" surcharge, and its
     * `pricingMeta` is `{ source: 'v3-import' }`.
     *
     * Without this option, an order with a stored `shipping` and no shipping line counts as
     * imported.
     */
    isImportedOrder?: (order: { id: ID; customFields: Record<string, unknown> }) => boolean;
    /**
     * @description
     * Called with a progress message after each chunk.
     */
    log?: (message: string) => void;
}

/**
 * @description
 * What {@link backfillOrderPricingSnapshot} did, or, in a preview, would do.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderPricingBackfillResult {
    orders: number;
    lines: number;
    shippingLines: number;
    surcharges: number;
    /**
     * @description
     * The orders that had been backfilled by `@vendure/v4-upgrade-plugin` and changed after its
     * high-water mark, so they were backfilled again.
     */
    ordersChangedSinceMark: number;
    /** The v3.9 `CancellationLine` rows that got their v4 values. */
    cancellationLinesConverted: number;
    /** The `CancellationLine` rows created for units cancelled before v3.9. */
    cancellationLinesCreated: number;
    /**
     * @description
     * The v3.9 `CancellationLine` rows whose stored net or gross differed from the value of the
     * cancelled units. They get the value of the units.
     */
    cancellationMismatches: number;
    /**
     * @description
     * The new `CancellationLine` rows that would have been worth less than 0, because the line's
     * v3.9 rows hold more than its cancellations took off it. They are worth 0.
     */
    clampedCancellations: number;
    /**
     * @description
     * The `CancellationLine` rows of units cancelled before a modification, with no stored value.
     * They are worth 0, so a refund of those units needs its amount set by hand.
     */
    unvaluedCancellations: number;
    /**
     * @description
     * The `CancellationLine` rows whose value is the lowest the stored rows allow, because a v3.8
     * cancellation rounded the promotions it rescaled. The value is never more than was paid.
     */
    estimatedCancellations: number;
    /**
     * @description
     * The lines whose item promotions were rescaled as the v3.8 migration would have, from an
     * amount that more than one amount fits, with `v38RescaleRan: false`.
     */
    estimatedMigrationLines: number;
    /**
     * @description
     * The lines with fewer units than were placed, more than their cancellations explain, on an
     * Order that was never modified. The units are taken as cancelled before v3.8.
     */
    cancellationsWithoutHistory: number;
    /**
     * @description
     * The cancellations stored with the same time as the Order's last modification, where only
     * their times could tell which came first: its ORDER_MODIFIED history entry is missing (for
     * the history entries), or it has no OrderModificationLines, as when it changed only the
     * shipping or a surcharge (for the v3.9 rows). They are taken as made after it, with the value
     * of their units. Each cancellation counts once.
     *
     * With UUID entity IDs, the backfill can order these records only by their times, for every
     * Order. SQLite stores times to the second, so there a cancellation in the same second as the
     * modification counts here too. When the last two modifications of an Order have the same
     * time, which of them is the last is a guess, so each of the Order's cancellations counts.
     */
    ambiguousCancellationTimes: number;
    /**
     * @description
     * The time taken as the move to v3.8 (see `v38UpgradedAt`), or `null` when there is none: the
     * shop never ran 3.8, or no order was priced on it.
     */
    v38UpgradedAt: Date | null;
    importedOrders: number;
    /** The shipping lines with no ShippingMethod created for imported orders. */
    importedShippingLines: number;
    /**
     * @description
     * The shipping lines that belong to no order (their `orderId` is NULL, which v3 can leave
     * behind), whose snapshot columns were filled, so that the constraints migration can make
     * them NOT NULL. They are not counted in `shippingLines`.
     *
     * @since 4.0.0
     */
    detachedShippingLines: number;
    /**
     * @description
     * The order lines that belong to no order (their `orderId` is NULL, which v3 can leave behind
     * when a line is removed from an order). Their snapshot columns are filled from their own stored
     * values, as those of `detachedShippingLines`. They are not counted in `lines`.
     *
     * @since 4.0.0
     */
    detachedOrderLines: number;
    /**
     * @description
     * The surcharges that belong to no order, filled as `detachedOrderLines`. They are not counted
     * in `surcharges`.
     *
     * @since 4.0.0
     */
    detachedSurcharges: number;
    /** The orders that got a difference surcharge, by kind. */
    differenceSurcharges: Record<V3BackfillDifferenceKind, number>;
    /**
     * @description
     * The orders that weren't placed, such as open carts, whose stored totals weren't the sum of
     * their parts. They get no difference surcharge: their totals become the sum of the parts, as
     * v3 would have recalculated them on the cart's next change.
     */
    repricedCarts: number;
    /**
     * @description
     * The same orders by kind and size in minor units, for example `rounding 1` or
     * `difference >100`.
     */
    differenceBySize: Record<string, number>;
    /** The same orders by kind, cause and size, for example `imported shipping 11-100`. */
    differenceByCause: Record<string, number>;
    /** Each order that got a difference surcharge. */
    differenceOrders: Array<{ orderId: ID } & V3BackfillDifference>;
    /**
     * @description
     * The orders whose stored values break an invariant of the price snapshot. They are written
     * as v3 stored them.
     */
    violationOrders: Array<{ orderId: ID; violations: string[] }>;
    /** The violations by invariant and part, for example `I7 OrderLine`. */
    violations: Record<string, number>;
    seconds: number;
    /**
     * @description
     * The time spent per phase, in milliseconds. `setup` splits the orders over the workers; the
     * others are summed over the workers.
     */
    msBreakdown: { setup: number; select: number; read: number; compute: number; write: number };
}

/**
 * @description
 * What {@link previewOrderPricingBackfill} found.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderPricingBackfillPreview {
    /**
     * @description
     * The orders the backfill would write: those with no snapshot, and those changed since the
     * high-water mark of `@vendure/v4-upgrade-plugin`.
     */
    ordersToBackfill: number;
    /** The full pass, computed and not written. */
    result: OrderPricingBackfillResult;
    /** The sample the estimate is measured on: written, then rolled back. */
    sample: { orders: number; seconds: number; workers: number };
    estimatedSeconds: number;
}

interface RunOptions extends OrderPricingBackfillOptions {
    /** Also select the orders changed at or after this time (for the preview). */
    redoSince?: Date;
    /** Stop after about this many orders (for the preview's sample). */
    limit?: number;
    /** Roll back every chunk after writing it (for the preview's sample). */
    rollback?: boolean;
    /** Compute, but don't write (for the preview's full pass). */
    readOnly?: boolean;
}

/** What the database shows of the move to v3.8. */
interface V38Cutoff {
    /** The database ran 3.8: `v38UpgradedAt` was given, or it has the `pricingUpdatedAt` column. */
    ran: boolean;
    /** The move to 3.8: cancellations from then on rescaled promotions. */
    since?: Date;
}

interface Schema {
    /** See {@link V38Cutoff}. */
    v38Since?: Date;
    hasQuotes: boolean;
    hasCancellationPrices: boolean;
    hasOrderPlacedAt: boolean;
}

/** The bucket of a difference, by its larger absolute amount, in minor units. */
export function differenceBucket(difference: { price: number; priceWithTax: number }): string {
    const d = Math.max(Math.abs(difference.price), Math.abs(difference.priceWithTax));
    return d <= 1 ? '1' : d <= 2 ? '2' : d <= 10 ? '3-10' : d <= 100 ? '11-100' : '>100';
}

function emptyResult(): OrderPricingBackfillResult {
    return {
        orders: 0,
        lines: 0,
        shippingLines: 0,
        surcharges: 0,
        ordersChangedSinceMark: 0,
        cancellationLinesConverted: 0,
        cancellationLinesCreated: 0,
        cancellationMismatches: 0,
        clampedCancellations: 0,
        unvaluedCancellations: 0,
        estimatedCancellations: 0,
        estimatedMigrationLines: 0,
        cancellationsWithoutHistory: 0,
        ambiguousCancellationTimes: 0,
        v38UpgradedAt: null,
        importedOrders: 0,
        importedShippingLines: 0,
        detachedShippingLines: 0,
        detachedOrderLines: 0,
        detachedSurcharges: 0,
        differenceSurcharges: { rounding: 0, difference: 0, imported: 0 },
        repricedCarts: 0,
        differenceBySize: {},
        differenceByCause: {},
        differenceOrders: [],
        violationOrders: [],
        violations: {},
        seconds: 0,
        msBreakdown: { setup: 0, select: 0, read: 0, compute: 0, write: 0 },
    };
}

const groupBy = <T>(rows: T[], key: (row: T) => string): Map<string, T[]> => {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
        const group = groups.get(key(row)) ?? [];
        group.push(row);
        groups.set(key(row), group);
    }
    return groups;
};

/**
 * Vendure stores a boolean custom field as `tinyint` on MySQL, which TypeORM reads as 1 or 0. The
 * GraphQL API shows it as a boolean, so `isImportedOrder` gets one on every database.
 */
const booleanCustomField = (t: BackfillTables, column: { type: unknown }, value: unknown) =>
    t.isMysql && column.type === 'tinyint' && value != null ? !!Number(value) : value;

/** The row with the highest key, and of those the highest ID. */
const newest = <T extends { id: ID }>(rows: T[], key: (row: T) => number): T | undefined =>
    rows.reduce<T | undefined>(
        (a, b) => (!a || key(b) > key(a) || (key(b) === key(a) && compareIds(b.id, a.id) > 0) ? b : a),
        undefined,
    );

/** IDs in a stable order: integers by value, UUIDs as strings. */
const increment = (record: Record<string, number>, key: string) => (record[key] = (record[key] ?? 0) + 1);

/**
 * The last OrderModification of an Order, and what places a cancellation before or after it.
 * v3's `modifyOrder()` cancels a reduced line (a v3.9 row and a history entry) and then saves an
 * OrderModificationLine for it, all before the OrderModification and its ORDER_MODIFIED history
 * entry, in one transaction. So where IDs are integers, they order them the same way on every
 * database:
 *
 * - a history entry against the ORDER_MODIFIED entry;
 * - a v3.9 row against the modification's first OrderModificationLine (both in
 *   `order_line_reference`). A row stored with an earlier time than the modification is before
 *   it whatever its ID: a row that an earlier backfill created has a new ID and the time of its
 *   history entry.
 *
 * Times are compared only when those records are missing: for the entries without the
 * ORDER_MODIFIED entry, and for the rows of a modification with no lines (one that changed only
 * the shipping or a surcharge), even when its entries are ordered by ID.
 *
 * UUIDs have no order, so with them every record is ordered by its `createdAt`. The records of one
 * transaction can have the same time, so a modification's own cancellations are those of its
 * time or earlier, and the others are compared with it by time only.
 */
interface LastModification {
    at?: Date;
    /** The key (see `sequence`) of its ORDER_MODIFIED history entry. */
    entryKey?: number;
    /** The key of its first OrderModificationLine. */
    firstLineKey?: number;
    /**
     * Its own cancellations: of the lines it reduced, made in its transaction, so after the
     * previous modification and after the Order entered `Modifying`. They come with it. A
     * cancellation made while the Order was in `Modifying`, of the line and quantity of an added
     * item's negative OrderModificationLine, would be taken as one; v3 allows it, but it is rare.
     */
    ownRows: Set<string>;
    ownEntries: Set<string>;
    /** With UUIDs, whether the modification before it has the same time. */
    tiedWithPrevious: boolean;
}

/** The rows of one order that the backfill reads, with what the writer needs besides. */
interface OrderInput {
    rows: V3OrderRows;
    customFields: Record<string, unknown>;
    /** When the order was placed, for the created `CancellationLine` rows with no known time. */
    placedAt: Date;
    /** The earliest `createdAt` of each line's v3.9 `CancellationLine` rows. */
    firstCancellationAt: Map<string, Date>;
}

class ChunkRunner {
    constructor(
        private qr: QueryRunner,
        private t: BackfillTables,
        private schema: Schema,
        private options: RunOptions,
        private result: OrderPricingBackfillResult,
    ) {}

    private inList(values: unknown[], params: unknown[]): string {
        return values.map(v => this.t.param(params.push(v) - 1)).join(', ');
    }

    private select(metadata: BackfillTables['order'], properties: string[]): string {
        return properties.map(p => `${this.t.col(metadata, p)} AS ${this.t.esc(p)}`).join(', ');
    }

    private async rowsOf(
        metadata: BackfillTables['order'],
        properties: string[],
        orderIds: ID[],
    ): Promise<any[]> {
        const params: unknown[] = [];
        return this.qr.query(
            `SELECT ${this.select(metadata, ['id', 'order', ...properties])} FROM ${this.t.table(metadata)}
             WHERE ${this.t.col(metadata, 'order')} IN (${this.inList(orderIds, params)})`,
            params,
        );
    }

    /** Deletes the rows that an earlier backfill of these orders created. */
    /**
     * Deletes the rows an earlier backfill created. The rows are found with a plain SELECT and
     * deleted by ID: on MySQL a `DELETE ... WHERE orderId IN (...)` takes gap locks even where it
     * matches nothing, and parallel workers that insert into those gaps wait on each other.
     */
    private async deleteCreatedRows(orderIds: ID[]) {
        const { t } = this;
        let params: unknown[] = [];
        const surcharges: any[] = await this.qr.query(
            `SELECT ${t.col(t.surcharge, 'id')} AS ${t.esc('id')} FROM ${t.table(t.surcharge)}
             WHERE ${t.col(t.surcharge, 'order')} IN (${this.inList(orderIds, params)})
               AND ${t.col(t.surcharge, 'sku')} IN (${this.inList([...V3_BACKFILL_SURCHARGE_SKUS], params)})`,
            params,
        );
        // On 3.x every shipping line has a ShippingMethod; one without is the backfill's.
        params = [];
        const shippingLines: any[] = await this.qr.query(
            `SELECT ${t.col(t.shipping, 'id')} AS ${t.esc('id')} FROM ${t.table(t.shipping)}
             WHERE ${t.col(t.shipping, 'order')} IN (${this.inList(orderIds, params)})
               AND ${t.col(t.shipping, 'shippingMethodId')} IS NULL`,
            params,
        );
        for (const [metadata, rows] of [
            [t.surcharge, surcharges],
            [t.shipping, shippingLines],
        ] as const) {
            if (rows.length) {
                params = [];
                await this.qr.query(
                    `DELETE FROM ${t.table(metadata)}
                     WHERE ${t.col(metadata, 'id')} IN (${this.inList(
                         rows.map(r => r.id),
                         params,
                     )})`,
                    params,
                );
            }
        }
    }

    /** The last OrderModification of each of the chunk's orders that has one. */
    private async lastModifications(
        ids: ID[],
        cancellations: any[],
        cancellationEntries: any[],
        entries: { modified: any[]; modifying: any[] },
    ): Promise<Map<string, LastModification>> {
        const { t } = this;
        const m = t.modification;
        const params: unknown[] = [];
        const modifications: any[] = await this.qr.query(
            `SELECT ${this.select(m, ['id', 'order', 'createdAt'])} FROM ${t.table(m)}
             WHERE ${t.col(m, 'order')} IN (${this.inList(ids, params)})`,
            params,
        );
        if (!modifications.length) {
            return new Map();
        }
        // Where a record falls among the others: its ID, or with UUIDs its time.
        const key =
            (metadata: BackfillTables['order']) =>
            (row: any): number =>
                t.idsAreOrdered
                    ? Number(row.id)
                    : (t.date(metadata, 'createdAt', row.createdAt)?.getTime() ?? -Infinity);
        // Whether a record is before one of the modification's own, which with UUIDs can have the
        // same time.
        const before = (k: number, bound: number) => (t.idsAreOrdered ? k < bound : k <= bound);
        const byKey =
            (metadata: BackfillTables['order']) =>
            (a: any, b: any): number =>
                key(metadata)(a) - key(metadata)(b) || compareIds(a.id, b.id);
        const h = key(t.history);
        const c = key(t.cancellation);
        modifications.sort(byKey(m));
        const ml = t.modificationLine;
        const lineParams: unknown[] = [ml.discriminatorValue];
        const modificationLines: any[] = await this.qr.query(
            `SELECT ${['id', 'orderLine', 'quantity', 'modification', 'createdAt'].map(p => `${t.col(ml, p)} AS ${t.esc(p)}`).join(', ')}
             FROM ${t.table(ml)}
             WHERE ${t.discriminator(ml)} = ${t.param(0)}
               AND ${t.col(ml, 'modification')} IN (${this.inList(
                   modifications.map(r => r.id),
                   lineParams,
               )})`,
            lineParams,
        );
        modificationLines.sort(byKey(ml));
        const linesOf = groupBy(modificationLines, l => String(l.modification));
        const entryOf = new Map<string, number>();
        for (const entry of entries.modified) {
            const modificationId = json<{ modificationId?: ID }>(entry.data)?.modificationId;
            if (modificationId != null) {
                entryOf.set(String(modificationId), h(entry));
            }
        }
        const last = new Map<string, LastModification>();
        for (const [order, ofOrder] of groupBy(modifications, r => String(r.order))) {
            const r = ofOrder[ofOrder.length - 1];
            const previous = ofOrder.length > 1 ? ofOrder[ofOrder.length - 2] : undefined;
            const lines = linesOf.get(String(r.id)) ?? [];
            const modification: LastModification = {
                at: t.date(m, 'createdAt', r.createdAt),
                entryKey: entryOf.get(String(r.id)),
                firstLineKey: lines.length ? key(ml)(lines[0]) : undefined,
                ownRows: new Set(),
                ownEntries: new Set(),
                tiedWithPrevious: !t.idsAreOrdered && !!previous && key(m)(previous) === key(m)(r),
            };
            last.set(order, modification);
            // Its transaction began after the previous modification, and its entries after the
            // Order entered `Modifying`.
            const previousLines = previous ? (linesOf.get(String(previous.id)) ?? []) : [];
            const rowsFrom = previousLines.length
                ? key(ml)(previousLines[previousLines.length - 1])
                : -Infinity;
            const entryKey = modification.entryKey;
            const entriesFrom = Math.max(
                previous ? (entryOf.get(String(previous.id)) ?? -Infinity) : -Infinity,
                ...entries.modifying
                    .filter(e => String(e.order) === order && entryKey != null && h(e) < entryKey)
                    .map(h),
            );
            // A reduced line's own cancellation is its newest row before the line's
            // OrderModificationLine, and its newest entry before the ORDER_MODIFIED entry, of
            // the quantity the line lost. An added item's OrderModificationLine can be negative
            // too (v3 stores the quantity added minus the line's), with no cancellation of its
            // own: with the entries there, a line whose entry isn't found has none.
            for (const line of [...lines].reverse()) {
                const quantity = -Number(line.quantity);
                if (quantity <= 0) {
                    continue;
                }
                if (entryKey != null) {
                    const entry = newest(
                        cancellationEntries.filter(e => {
                            const cancelled = json<{
                                lines?: Array<{ orderLineId: ID; quantity: number }>;
                            }>(e.data)?.lines;
                            return (
                                String(e.order) === order &&
                                h(e) > entriesFrom &&
                                before(h(e), entryKey) &&
                                !modification.ownEntries.has(String(e.id)) &&
                                cancelled?.length === 1 &&
                                String(cancelled[0].orderLineId) === String(line.orderLine) &&
                                Number(cancelled[0].quantity) === quantity
                            );
                        }),
                        h,
                    );
                    if (!entry) {
                        continue;
                    }
                    modification.ownEntries.add(String(entry.id));
                }
                const row = newest(
                    cancellations.filter(
                        cl =>
                            String(cl.orderLine) === String(line.orderLine) &&
                            c(cl) > rowsFrom &&
                            before(c(cl), key(ml)(line)) &&
                            !modification.ownRows.has(String(cl.id)),
                    ),
                    c,
                );
                if (row && Number(row.quantity) === quantity) {
                    modification.ownRows.add(String(row.id));
                }
            }
        }
        return last;
    }

    /** Reads the v3 rows of the chunk's orders. */
    async read(orderRows: any[]): Promise<OrderInput[]> {
        const { t, schema } = this;
        const ids: ID[] = orderRows.map(o => o.id);
        const lines = await this.rowsOf(
            t.line,
            [
                'listPrice',
                'listPriceIncludesTax',
                'initialListPrice',
                'quantity',
                'orderPlacedQuantity',
                'adjustments',
                'taxLines',
                ...(schema.hasQuotes ? ['quotedLinePrice', 'quotedQuantity'] : []),
            ],
            ids,
        );
        const shippingLines = await this.rowsOf(
            t.shipping,
            ['listPrice', 'listPriceIncludesTax', 'adjustments', 'taxLines', 'shippingMethodId'],
            ids,
        );
        const surcharges = await this.rowsOf(
            t.surcharge,
            ['description', 'sku', 'listPrice', 'listPriceIncludesTax', 'taxLines'],
            ids,
        );
        let cancellations: any[] = [];
        if (lines.length) {
            // Joined through the lines, so the parameters are the chunk's order IDs, however
            // many lines the orders have.
            const params: unknown[] = [];
            const c = t.cancellation;
            const prices = schema.hasCancellationPrices ? ['price', 'priceWithTax'] : [];
            const columns = ['id', 'orderLine', 'quantity', 'createdAt', ...prices]
                .map(p => `c.${t.col(c, p)} AS ${t.esc(p)}`)
                .join(', ');
            cancellations = await this.qr.query(
                `SELECT ${columns} FROM ${t.table(c)} c
                 INNER JOIN ${t.table(t.line)} ol ON ol.${t.col(t.line, 'id')} = c.${t.col(c, 'orderLine')}
                 WHERE c.${t.discriminator(c)} = ${t.param(params.push(c.discriminatorValue) - 1)}
                   AND ol.${t.col(t.line, 'order')} IN (${this.inList(ids, params)})`,
                params,
            );
        }
        const h = t.history;
        const historyParams: unknown[] = [
            HistoryEntryType.ORDER_CANCELLATION,
            HistoryEntryType.ORDER_MODIFIED,
            HistoryEntryType.ORDER_STATE_TRANSITION,
        ];
        // The transitions into `Modifying` bound a modification's own cancellations from below.
        const history: any[] = await this.qr.query(
            `SELECT ${this.select(h, ['id', 'order', 'type', 'createdAt', 'data'])} FROM ${t.table(h)}
             WHERE (${t.col(h, 'type')} IN (${t.param(0)}, ${t.param(1)})
                 OR (${t.col(h, 'type')} = ${t.param(2)} AND ${t.col(h, 'data')} LIKE '%"to":"Modifying"%'))
               AND ${t.col(h, 'order')} IN (${this.inList(ids, historyParams)})`,
            historyParams,
        );
        const ofType = (type: HistoryEntryType) => history.filter(e => e.type === type);
        const historyRows = ofType(HistoryEntryType.ORDER_CANCELLATION);
        const lastModification = await this.lastModifications(ids, cancellations, historyRows, {
            modified: ofType(HistoryEntryType.ORDER_MODIFIED),
            modifying: ofType(HistoryEntryType.ORDER_STATE_TRANSITION).filter(
                e => json<{ to?: string }>(e.data)?.to === 'Modifying',
            ),
        });
        // The cancellations whose time is the modification's, where only times could order
        // them, by entry, or by row where the entries are ordered by ID: each counts once.
        const ambiguous = new Set<string>();
        const timeBefore = (modification: LastModification, at: Date | undefined, key?: string) => {
            if (!modification.at) {
                return true;
            }
            if (key && at && at.getTime() === modification.at.getTime()) {
                ambiguous.add(key);
            }
            return !at || at.getTime() < modification.at.getTime();
        };
        const orderOfLineId = new Map(lines.map(l => [String(l.id), String(l.order)]));
        for (const [orderId, modification] of lastModification) {
            if (!modification.tiedWithPrevious) {
                continue;
            }
            const entries = historyRows.filter(e => String(e.order) === orderId);
            const tied = entries.length
                ? entries.map(e => `entry:${String(e.id)}`)
                : cancellations
                      .filter(cl => orderOfLineId.get(String(cl.orderLine)) === orderId)
                      .map(cl => `row:${String(cl.id)}`);
            tied.forEach(k => ambiguous.add(k));
        }
        // Whether a v3.9 row or a history entry came before the Order's last modification.
        const rowBefore = (orderId: ID, row: any, at: Date | undefined) => {
            const modification = lastModification.get(String(orderId));
            if (!modification || modification.ownRows.has(String(row.id))) {
                return false;
            }
            if (at && modification.at && at.getTime() < modification.at.getTime()) {
                return true;
            }
            if (t.idsAreOrdered && modification.firstLineKey != null) {
                return Number(row.id) < modification.firstLineKey;
            }
            // When the entries are ordered by time too, the entry counts the cancellation.
            return timeBefore(
                modification,
                at,
                t.idsAreOrdered && modification.entryKey != null ? `row:${String(row.id)}` : undefined,
            );
        };
        const entryBefore = (entry: any, at: Date | undefined) => {
            const modification = lastModification.get(String(entry.order));
            if (!modification || modification.ownEntries.has(String(entry.id))) {
                return false;
            }
            return t.idsAreOrdered && modification.entryKey != null
                ? Number(entry.id) < modification.entryKey
                : timeBefore(modification, at, `entry:${String(entry.id)}`);
        };

        const byOrder = new Map<string, OrderInput>();
        for (const o of orderRows) {
            byOrder.set(String(o.id), {
                rows: {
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
                    cancellationLines: [],
                    imported: false,
                    placed: schema.hasOrderPlacedAt ? o.orderPlacedAt != null : true,
                    // Any modification counts, even one that changed only the shipping or a
                    // surcharge: the stored lines can't show which units it touched, so the
                    // cancellations before it get no value rather than a guessed one.
                    modified: lastModification.has(String(o.id)),
                    v38MigrationRan: this.options.v38RescaleRan === true,
                },
                customFields: o.customFields ?? {},
                placedAt:
                    t.date(t.order, 'orderPlacedAt', o.orderPlacedAt) ??
                    t.date(t.order, 'createdAt', o.createdAt) ??
                    new Date(0),
                firstCancellationAt: new Map(),
            });
        }
        const orderOfLine = new Map<string, OrderInput>();
        const lineRows = new Map<string, V3OrderLineRow>();
        const bases = this.options.v38AmbiguousOrderLineQuantityBases ?? {};
        for (const l of lines) {
            const input = byOrder.get(String(l.order));
            if (!input) {
                continue;
            }
            orderOfLine.set(String(l.id), input);
            const line: V3OrderLineRow = {
                id: l.id,
                listPrice: Number(l.listPrice),
                listPriceIncludesTax: !!l.listPriceIncludesTax,
                initialListPrice: num(l.initialListPrice) ?? Number(l.listPrice),
                quantity: Number(l.quantity),
                orderPlacedQuantity: Number(l.orderPlacedQuantity ?? 0),
                adjustments: json<Adjustment[]>(l.adjustments),
                taxLines: json<StoredTaxLine[]>(l.taxLines),
                quotedLinePrice: num(l.quotedLinePrice),
                quotedQuantity: num(l.quotedQuantity),
                cancellations: [],
                ...(bases[String(l.id)] != null ? { v38MigrationBasis: bases[String(l.id)] } : {}),
            };
            lineRows.set(String(l.id), line);
            input.rows.lines.push(line);
        }
        // Rows that an earlier backfill created are left out. A run deletes them first; a preview,
        // which writes nothing, reads past them, so both see the order as v3 stored it.
        for (const sl of shippingLines.filter(row => row.shippingMethodId != null)) {
            byOrder.get(String(sl.order))?.rows.shippingLines.push({
                id: sl.id,
                listPrice: Number(sl.listPrice),
                listPriceIncludesTax: !!sl.listPriceIncludesTax,
                adjustments: json<Adjustment[]>(sl.adjustments),
                taxLines: json<StoredTaxLine[]>(sl.taxLines),
            });
        }
        for (const sc of surcharges.filter(row => !V3_BACKFILL_SURCHARGE_SKUS.includes(row.sku))) {
            byOrder.get(String(sc.order))?.rows.surcharges.push({
                id: sc.id,
                description: sc.description,
                sku: sc.sku,
                listPrice: Number(sc.listPrice),
                listPriceIncludesTax: !!sc.listPriceIncludesTax,
                taxLines: json<StoredTaxLine[]>(sc.taxLines),
            });
        }
        // Ordered as `OrderLine.getRefundPriceParts()` orders them, so the split matches.
        const byTime = (metadata: BackfillTables['order']) => (a: any, b: any) =>
            (t.date(metadata, 'createdAt', a.createdAt)?.getTime() ?? 0) -
                (t.date(metadata, 'createdAt', b.createdAt)?.getTime() ?? 0) || compareIds(a.id, b.id);
        cancellations.sort(byTime(t.cancellation));
        const rowQuantity = new Map<string, number>();
        for (const c of cancellations) {
            const input = orderOfLine.get(String(c.orderLine));
            if (!input) {
                continue;
            }
            const at = t.date(t.cancellation, 'createdAt', c.createdAt);
            input.rows.cancellationLines.push({
                id: c.id,
                orderLineId: c.orderLine,
                quantity: Number(c.quantity),
                price: num(c.price),
                priceWithTax: num(c.priceWithTax),
                beforeModification: rowBefore(input.rows.order.id, c, at),
            });
            rowQuantity.set(
                String(c.orderLine),
                (rowQuantity.get(String(c.orderLine)) ?? 0) + Number(c.quantity),
            );
            if (at && !input.firstCancellationAt.has(String(c.orderLine))) {
                input.firstCancellationAt.set(String(c.orderLine), at);
            }
        }
        // Each ORDER_CANCELLATION entry lists the lines and quantities it cancelled.
        historyRows.sort(byTime(h));
        const historyOfLine = new Map<string, V3LineCancellation[]>();
        for (const entry of historyRows) {
            const at = t.date(h, 'createdAt', entry.createdAt);
            const data = json<{ lines?: Array<{ orderLineId: ID; quantity: number }> }>(entry.data);
            const beforeModification = entryBefore(entry, at);
            for (const l of data?.lines ?? []) {
                const steps = historyOfLine.get(String(l.orderLineId)) ?? [];
                steps.push({
                    quantity: Number(l.quantity),
                    rescaled:
                        !!this.schema.v38Since && !!at && at.getTime() >= this.schema.v38Since.getTime(),
                    beforeModification,
                    ...(at ? { cancelledAt: at } : {}),
                });
                historyOfLine.set(String(l.orderLineId), steps);
            }
        }
        this.result.ambiguousCancellationTimes += ambiguous.size;
        for (const [lineId, line] of lineRows) {
            const input = orderOfLine.get(lineId);
            if (!input) {
                continue;
            }
            const steps = [...(historyOfLine.get(lineId) ?? [])];
            // The newest entries made the v3.9 rows; the older ones have no row.
            let covered = rowQuantity.get(lineId) ?? 0;
            while (covered > 0 && steps.length) {
                const step = steps.pop();
                if (!step) {
                    break;
                }
                if (step.quantity > covered) {
                    // Partly covered: the rest of the entry's units have no row.
                    steps.push({ ...step, quantity: step.quantity - covered });
                }
                covered -= step.quantity;
            }
            const recorded =
                steps.reduce((total, step) => total + step.quantity, 0) + (rowQuantity.get(lineId) ?? 0);
            const missing = line.orderPlacedQuantity - line.quantity - recorded;
            // Units missing from the line with no history entry. On a modified Order a modification
            // may have removed them, so they only count as cancelled on an Order never modified.
            if (missing > 0 && !input.rows.modified) {
                steps.unshift({ quantity: missing, rescaled: false, beforeModification: false });
                this.result.cancellationsWithoutHistory++;
            }
            line.cancellations = steps;
        }
        for (const input of byOrder.values()) {
            const { rows } = input;
            const storedShipping = rows.order.shipping !== 0 || rows.order.shippingWithTax !== 0;
            rows.imported = this.options.isImportedOrder
                ? this.options.isImportedOrder({ id: rows.order.id, customFields: input.customFields })
                : rows.shippingLines.length === 0 && storedShipping;
        }
        return [...byOrder.values()];
    }

    private count(input: OrderInput, out: V4OrderBackfill) {
        const r = this.result;
        r.orders++;
        r.lines += input.rows.lines.length;
        r.shippingLines += input.rows.shippingLines.length;
        r.surcharges += input.rows.surcharges.length;
        r.cancellationMismatches += out.cancellationMismatches;
        r.clampedCancellations += out.clampedCancellations;
        r.unvaluedCancellations += out.unvaluedCancellations;
        r.estimatedCancellations += out.estimatedCancellations;
        r.estimatedMigrationLines += out.estimatedMigrationLines;
        for (const c of out.cancellationLines) {
            if (c.id != null) {
                r.cancellationLinesConverted++;
            } else {
                r.cancellationLinesCreated++;
            }
        }
        if (out.imported) {
            r.importedOrders++;
        }
        if (out.importedShippingLine) {
            r.importedShippingLines++;
        }
        if (out.repricedCart) {
            r.repricedCarts++;
        }
        if (out.difference) {
            const d = out.difference;
            const bucket = differenceBucket(d);
            r.differenceSurcharges[d.kind]++;
            increment(r.differenceBySize, `${d.kind} ${bucket}`);
            increment(r.differenceByCause, `${d.kind} ${d.cause} ${bucket}`);
            r.differenceOrders.push({ orderId: input.rows.order.id, ...d });
        }
        if (out.violations.length) {
            r.violationOrders.push({ orderId: input.rows.order.id, violations: out.violations });
            for (const v of out.violations) {
                increment(r.violations, violationKey(v));
            }
        }
    }

    /** Reads, converts and writes one chunk of orders. */
    async run(orderRows: any[]) {
        const r = this.result;
        const ids: ID[] = orderRows.map(o => o.id);
        let s = Date.now();
        if (!this.options.readOnly) {
            await this.deleteCreatedRows(ids);
        }
        const inputs = await this.read(orderRows);
        r.msBreakdown.read += Date.now() - s;

        s = Date.now();
        const converted = inputs.map(input => ({ input, out: backfillV3Order(input.rows) }));
        for (const { input, out } of converted) {
            this.count(input, out);
        }
        r.msBreakdown.compute += Date.now() - s;
        if (this.options.readOnly) {
            return;
        }
        s = Date.now();
        await this.write(converted);
        r.msBreakdown.write += Date.now() - s;
    }

    private async write(converted: Array<{ input: OrderInput; out: V4OrderBackfill }>) {
        const { t } = this;
        const values = converted.map(({ input, out }) => ({ input, v: v4ColumnValues(out) }));
        const properties = (rows: Array<Record<string, unknown>>) =>
            rows.length ? Object.keys(rows[0]).filter(k => k !== 'id') : [];
        const toUpdate = (rows: Array<Record<string, unknown> & { id?: ID }>) =>
            rows.map(({ id, ...rest }) => ({ id: id as ID, values: rest }));

        const lines = values.flatMap(({ v }) => v.lines);
        await t.update(t.line, properties(lines), toUpdate(lines));

        const shippingLines = values.flatMap(({ v }) => v.shippingLines);
        const existingShipping = shippingLines.filter(sl => sl.id !== IMPORTED_SHIPPING_LINE_ID);
        await t.update(t.shipping, properties(existingShipping), toUpdate(existingShipping));
        const newShipping = values.flatMap(({ input, v }) =>
            v.shippingLines
                .filter(sl => sl.id === IMPORTED_SHIPPING_LINE_ID)
                .map(({ id, ...rest }) => ({ ...rest, order: input.rows.order.id })),
        );
        await t.insert(t.shipping, properties(newShipping), newShipping);

        const surcharges = values.flatMap(({ v }) => v.surcharges);
        const existingSurcharges = surcharges.filter(sc => sc.id != null);
        await t.update(t.surcharge, properties(existingSurcharges), toUpdate(existingSurcharges));
        const newSurcharges = values.flatMap(({ input, v }) =>
            v.surcharges
                .filter(sc => sc.id == null)
                .map(({ id, ...rest }) => ({ ...rest, order: input.rows.order.id })),
        );
        await t.insert(t.surcharge, properties(newSurcharges), newSurcharges);

        const cancellations = values.flatMap(({ v }) => v.cancellationLines);
        const existingCancellations = cancellations
            .filter(c => c.id != null)
            .map(({ orderLineId, quantity, ...rest }) => rest);
        await t.update(t.cancellation, properties(existingCancellations), toUpdate(existingCancellations));
        const newCancellations = values.flatMap(({ input, v }) =>
            v.cancellationLines
                .filter(c => c.id == null)
                .map(({ id, orderLineId, createdAt: cancelledAt, ...rest }) => {
                    // Older than the line's v3.9 rows, so a refund takes these units first.
                    const first = input.firstCancellationAt.get(String(orderLineId));
                    const at = (cancelledAt as Date | undefined) ?? input.placedAt;
                    const createdAt =
                        first && first.getTime() <= at.getTime() ? new Date(first.getTime() - 1) : at;
                    return { ...rest, orderLine: orderLineId, createdAt, updatedAt: createdAt };
                }),
        );
        await t.insert(
            t.cancellation,
            properties(newCancellations),
            newCancellations,
            t.cancellation.discriminatorValue,
        );

        const orders = values.map(({ input, v }) => ({ id: input.rows.order.id, values: v.order }));
        await t.update(t.order, Object.keys(orders[0]?.values ?? {}), orders);
    }
}

/**
 * The 3.8 rescale (`rescaleOrderLinePromotionAdjustments()`) fixed the item promotions of lines
 * that a cancellation before 3.8 had reduced. The data can't show whether it ran, so the
 * backfill stops when such lines exist, unless the caller says it ran.
 */
async function assertRescaleRan(qr: QueryRunner, t: BackfillTables, options: RunOptions, v38: V38Cutoff) {
    if (options.v38RescaleRan !== undefined || !v38.ran) {
        // The shop never ran 3.8, so the migration didn't run either, and the backfill replays it.
        return;
    }
    const { since } = v38;
    const count = await countRescaledLines(qr, t, since);
    if (count > 0) {
        const cutoff = since ? since.toISOString() : 'now: no order has a pricingUpdatedAt';
        throw new Error(
            `${count} order line(s) were partly cancelled before Vendure 3.8 (taken as before ${cutoff}). ` +
                'The order pricing backfill reads their promotions as the 3.8 migration ' +
                'rescaleOrderLinePromotionAdjustments() left them. Pass { v38RescaleRan: true } if it ran, ' +
                'or { v38RescaleRan: false } if it did not. If this database never ran 3.8, pass ' +
                '{ v38RescaleRan: false }.',
        );
    }
}

/**
 * For the generated v4 migration: whether the database ran 3.8 (it has `pricingUpdatedAt`), and
 * how many lines the 3.8 rescale changed, for which the backfill needs `v38RescaleRan`.
 *
 * @internal
 */
export async function findV38RescaledLines(qr: QueryRunner): Promise<{ ran: boolean; lines: number }> {
    const t = new BackfillTables(qr);
    const v38 = await v38Cutoff(qr, t, {});
    return { ran: v38.ran, lines: v38.ran ? await countRescaledLines(qr, t, v38.since) : 0 };
}

/** The lines the 3.8 rescale changed: reduced, with an item promotion, and cancelled before 3.8. */
async function countRescaledLines(qr: QueryRunner, t: BackfillTables, since: Date | undefined) {
    const l = (p: string) => `ol.${t.col(t.line, p)}`;
    const h = (p: string) => `h.${t.col(t.history, p)}`;
    const m = (p: string) => `m.${t.col(t.modification, p)}`;
    // One parameter per placeholder: SQLite and MySQL bind them by position.
    const params: unknown[] = [];
    const bind = (value: unknown) => t.param(params.push(value) - 1);
    const cancellation = HistoryEntryType.ORDER_CANCELLATION;
    // Before the timestamptz migration, as when the v4 migration is generated, the instant of each
    // `createdAt`, which the session timezone wrote (see v38Cutoff())
    const cancelledAt = await readAsInstants(
        qr,
        t.history.tablePath,
        t.columnName(t.history, 'createdAt'),
        true,
    );
    // The lines the migration changed: reduced, with an item promotion, and cancelled before 3.8.
    // The reader also takes the units of a reduced line on an order with no cancellation entry
    // and no modification as cancelled before 3.8, so those lines count too.
    const [row] = await qr.query(
        `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(t.line)} ol
         WHERE ${l('quantity')} > 0 AND ${l('quantity')} < ${l('orderPlacedQuantity')}
           AND ${l('adjustments')} LIKE '%"type":"PROMOTION"%'
           AND (
               EXISTS (SELECT 1 FROM ${t.table(t.history)} h
                   WHERE ${h('order')} = ${l('order')} AND ${h('type')} = ${bind(cancellation)}${
                       // With no order priced on 3.8, every cancellation is from before it.
                       since
                           ? ` AND ${cancelledAt(h('createdAt'))} < ${bind(historyCutoffValue(t, since))}`
                           : ''
                   })
               OR (
                   NOT EXISTS (SELECT 1 FROM ${t.table(t.history)} h
                       WHERE ${h('order')} = ${l('order')} AND ${h('type')} = ${bind(cancellation)})
                   AND NOT EXISTS (SELECT 1 FROM ${t.table(t.modification)} m
                       WHERE ${m('order')} = ${l('order')})
               )
           )`,
        params,
    );
    return Number(row?.count ?? 0);
}

/**
 * When the shop moved to v3.8: the `v38UpgradedAt` option, else the earliest `pricingUpdatedAt`,
 * a column v3.8 added and sets on each pricing run. Without the column, the shop never ran 3.8.
 * With the column but no value, it ran 3.8 and priced no order since, so every cancellation is
 * from before it.
 *
 * The cutoff is truncated to the second. On SQLite, v3 writes `history_entry.createdAt` to the
 * second, while `pricingUpdatedAt` has milliseconds, so a cancellation in the same second as the
 * first 3.8 pricing run would read as one from before 3.8. The truncation errs towards "after
 * 3.8", and is wrong only for a cancellation made on v3.7 less than a second before the cutoff,
 * that is, the shop was upgraded, restarted and priced an order within the same second as it.
 * The other way, every such shop would have to decide `v38RescaleRan`, and lines cancelled on 3.8
 * would be read as not rescaled.
 *
 * On Postgres before the timestamptz migration, as when the v4 migration is generated, the dates are
 * read as the instants that the migration converts them to: pre-v4 Vendure wrote `pricingUpdatedAt`
 * in the timezone of the server process, and `history_entry.createdAt` in the session timezone of
 * the database, so their raw values differ by the two zones' offsets. The upgrade preview of the
 * CLI reads them the same way.
 */
async function v38Cutoff(qr: QueryRunner, t: BackfillTables, options: RunOptions): Promise<V38Cutoff> {
    if (options.v38UpgradedAt) {
        return { ran: true, since: toWholeSecond(options.v38UpgradedAt) };
    }
    if (!(await t.hasColumn(t.order, 'pricingUpdatedAt'))) {
        return { ran: false };
    }
    const pricedAt = await readAsInstants(
        qr,
        t.order.tablePath,
        t.columnName(t.order, 'pricingUpdatedAt'),
        false,
    );
    const [row] = await qr.query(
        `SELECT MIN(${pricedAt(t.col(t.order, 'pricingUpdatedAt'))}) AS ${t.esc('since')} FROM ${t.table(t.order)}`,
    );
    const since = t.date(t.order, 'pricingUpdatedAt', row?.since);
    return { ran: true, since: since && toWholeSecond(since) };
}

/**
 * The whole-second cutoff as `history_entry.createdAt` stores it. SQLite stores dates as text and
 * compares them as text, and v3 wrote the column there to the second (`2021-06-01 12:00:00`), which
 * sorts before the same second with milliseconds (`2021-06-01 12:00:00.000`). So the cutoff is
 * bound without them: a v3 row of its second is then not before it, nor is a row with milliseconds.
 */
function historyCutoffValue(t: BackfillTables, since: Date): unknown {
    const value = t.value(t.history, 'createdAt', since);
    return t.isSqlite && typeof value === 'string' ? value.replace(/\.000$/, '') : value;
}

/** The date without its milliseconds. Time zone offsets are whole minutes, so this is the same in any of them. */
function toWholeSecond(date: Date): Date {
    return new Date(Math.floor(date.getTime() / 1000) * 1000);
}

/**
 * A table of `@vendure/v4-upgrade-plugin` (by default `v4_upgrade_state`), with the configured
 * prefix and schema.
 */
export function upgradeTablePath(qr: QueryRunner, name = UPGRADE_STATE_TABLE): string {
    const options = qr.connection.options as { entityPrefix?: string; schema?: string; database?: string };
    return qr.connection.driver.buildTableName(
        `${options.entityPrefix ?? ''}${name}`,
        options.schema,
        typeof options.database === 'string' && !isPostgresDatabase(qr.connection.options.type)
            ? options.database
            : undefined,
    );
}

/** The `v4_upgrade_state` row of the backfill, if the table and the row exist. */
export async function readUpgradeState(
    qr: QueryRunner,
    t: BackfillTables,
): Promise<{ highWaterMark?: string; redoneSince?: string } | undefined> {
    const tablePath = upgradeTablePath(qr);
    const table = t.path(tablePath);
    if (!(await qr.hasTable(tablePath))) {
        return undefined;
    }
    const [row] = await qr.query(
        `SELECT ${t.esc('value')} AS ${t.esc('value')} FROM ${table} WHERE ${t.esc('key')} = ${t.param(0)}`,
        [UPGRADE_STATE_KEY],
    );
    return row ? (json<{ highWaterMark?: string; redoneSince?: string }>(row.value) ?? undefined) : undefined;
}

/**
 * Marks the orders that changed at or after the high-water mark as not backfilled (`total` null),
 * and records it in the state row in the same transaction, so a resumed run doesn't mark the
 * orders it has backfilled since.
 */
export async function markChangedOrders(
    qr: QueryRunner,
    t: BackfillTables,
    state: { highWaterMark?: string; redoneSince?: string },
): Promise<number> {
    if (!state.highWaterMark || state.redoneSince === state.highWaterMark) {
        return 0;
    }
    const table = t.path(upgradeTablePath(qr));
    const mark = t.value(t.order, 'updatedAt', new Date(state.highWaterMark));
    const own = !qr.isTransactionActive;
    if (own) {
        await qr.startTransaction();
    }
    try {
        const [row] = await qr.query(
            `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(t.order)}
             WHERE ${t.col(t.order, 'total')} IS NOT NULL AND ${t.col(t.order, 'updatedAt')} >= ${t.param(0)}`,
            [mark],
        );
        await qr.query(
            `UPDATE ${t.table(t.order)} SET ${t.col(t.order, 'total')} = NULL${t.keepUpdatedAt(t.order)}
             WHERE ${t.col(t.order, 'total')} IS NOT NULL AND ${t.col(t.order, 'updatedAt')} >= ${t.param(0)}`,
            [mark],
        );
        await qr.query(
            `UPDATE ${table} SET ${t.esc('value')} = ${t.param(0)} WHERE ${t.esc('key')} = ${t.param(1)}`,
            [JSON.stringify({ ...state, redoneSince: state.highWaterMark }), UPGRADE_STATE_KEY],
        );
        if (own) {
            await qr.commitTransaction();
        }
        return Number(row?.count ?? 0);
    } catch (e) {
        if (own) {
            await qr.rollbackTransaction();
        }
        throw e;
    }
}

function workerCount(t: BackfillTables, options: RunOptions): number {
    return t.isSqlite ? 1 : Math.max(1, options.workers ?? 4);
}

/**
 * The backfill writes the v4 columns, so the v4 schema migration adds them first: the snapshot
 * columns, and on a database from before v3.9 the CancellationLine `price` and `priceWithTax`
 * that v3.9 added. An imported order gets a shipping line with no ShippingMethod, so that column
 * must take a null. Checked before any order is read, so a missing column stops the backfill
 * before it has done any work. On SQLite the bulk update needs `UPDATE … FROM`, which came in
 * SQLite 3.33.
 */
export async function assertBackfillSchema(
    qr: Pick<QueryRunner, 'getTable'> & { query(sql: string): Promise<any[]> },
    t: Pick<
        BackfillTables,
        'order' | 'line' | 'shipping' | 'surcharge' | 'cancellation' | 'columnName' | 'isSqlite'
    >,
) {
    if (t.isSqlite) {
        const [{ version }] = await qr.query('SELECT sqlite_version() AS version');
        const [major, minor] = String(version).split('.').map(Number);
        if (major < 3 || (major === 3 && minor < 33)) {
            throw new Error(
                `The order pricing backfill needs SQLite 3.33 or later, for UPDATE … FROM. This database runs SQLite ${String(version)}.`,
            );
        }
    }
    const byEntity = {
        Order: t.order,
        OrderLine: t.line,
        ShippingLine: t.shipping,
        Surcharge: t.surcharge,
        CancellationLine: t.cancellation,
    };
    const required: Array<[EntityMetadata, string]> = [
        ...V4_ORDER_PRICING_SNAPSHOT_COLUMNS.map(
            c => [byEntity[c.entity], c.name] as [EntityMetadata, string],
        ),
        [t.cancellation, 'price'],
        [t.cancellation, 'priceWithTax'],
    ];
    const tables = new Map<string, Table | undefined>();
    for (const metadata of Object.values(byEntity)) {
        if (!tables.has(metadata.tablePath)) {
            tables.set(metadata.tablePath, await qr.getTable(metadata.tablePath));
        }
    }
    const problems = required
        .map(([metadata, property]) => [metadata.tablePath, t.columnName(metadata, property)])
        .filter(([table, column]) => !tables.get(table)?.findColumnByName(column))
        .map(([table, column]) => `${table}.${column} is missing`);
    const methodColumn = t.columnName(t.shipping, 'shippingMethod');
    if (tables.get(t.shipping.tablePath)?.findColumnByName(methodColumn)?.isNullable === false) {
        problems.push(`${t.shipping.tablePath}.${methodColumn} is NOT NULL`);
    }
    if (problems.length) {
        throw new Error(
            'The order pricing backfill writes the v4 columns, so the v4 schema migration must add them ' +
                `before it runs, as nullable: ${problems.join(', ')}.`,
        );
    }
}

function assertNotNested(queryRunner: QueryRunner, t: BackfillTables, options: RunOptions) {
    if (queryRunner.isTransactionActive && workerCount(t, options) > 1) {
        throw new Error(
            'The order pricing backfill runs on its own connections in parallel, so it cannot run inside ' +
                "the migration's transaction. Run it from a migration with `transaction = false`, or pass { workers: 1 }.",
        );
    }
}

/** The WHERE clause of the orders to backfill. */
function selection(t: BackfillTables, options: RunOptions, p: (v: unknown) => string): string {
    const total = `${t.col(t.order, 'total')} IS NULL`;
    return options.redoSince
        ? `(${total} OR ${t.col(t.order, 'updatedAt')} >= ${p(t.value(t.order, 'updatedAt', options.redoSince))})`
        : total;
}

/**
 * One worker's share of the orders: the IDs after `after` (from the first, when it is undefined)
 * up to and including `to`. The bounds are IDs as the database returns them and are only
 * compared by the database, so no arithmetic assumes a numeric ID.
 */
interface OrderIdRange {
    after?: ID;
    to: ID;
}

/**
 * Splits the IDs of the orders to backfill into one range per worker, of about the same number of
 * orders, so each worker reads its orders with a range scan of the primary key.
 */
async function idRanges(
    qr: QueryRunner,
    t: BackfillTables,
    options: RunOptions,
    workers: number,
): Promise<OrderIdRange[]> {
    const params: unknown[] = [];
    const id = t.col(t.order, 'id');
    // ORDER BY and window functions, not MAX(), which Postgres doesn't define for uuid.
    if (workers === 1) {
        const [row] = await qr.query(
            `SELECT ${id} AS ${t.esc('id')} FROM ${t.table(t.order)}
             WHERE ${selection(t, options, v => t.param(params.push(v) - 1))}
             ORDER BY ${id} DESC LIMIT 1`,
            params,
        );
        return row ? [{ to: row.id }] : [];
    }
    // The highest ID of each of `workers` groups of the same size, in ID order, so a stretch of
    // orders that are done already isn't one worker's share: the rows whose next row is in
    // another group, or that have none.
    const e = (name: string) => t.esc(name);
    const tiles: any[] = await qr.query(
        `SELECT ${e('id')} FROM (
             SELECT ${e('id')}, ${e('tile')}, LEAD(${e('tile')}) OVER (ORDER BY ${e('id')}) AS ${e('next')} FROM (
                 SELECT ${id} AS ${e('id')}, NTILE(${workers}) OVER (ORDER BY ${id}) AS ${e('tile')}
                 FROM ${t.table(t.order)} WHERE ${selection(t, options, v => t.param(params.push(v) - 1))}
             ) a
         ) b WHERE ${e('next')} IS NULL OR ${e('next')} <> ${e('tile')} ORDER BY ${e('id')}`,
        params,
    );
    return tiles.map((tile, i) => ({ after: i === 0 ? undefined : tiles[i - 1].id, to: tile.id }));
}

async function runWorkers(
    queryRunner: QueryRunner,
    options: RunOptions,
    v38: V38Cutoff,
): Promise<OrderPricingBackfillResult> {
    const t = new BackfillTables(queryRunner);
    const workers = workerCount(t, options);
    const chunkSize = options.chunkSize ?? 500;
    assertNotNested(queryRunner, t, options);
    const nested = queryRunner.isTransactionActive;
    const schema: Schema = {
        hasQuotes: await t.hasColumn(t.line, 'quotedLinePrice'),
        hasCancellationPrices: await t.hasColumn(t.cancellation, 'price'),
        hasOrderPlacedAt: await t.hasColumn(t.order, 'orderPlacedAt'),
        v38Since: v38.since,
    };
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
                booleanCustomField(
                    t,
                    c,
                    queryRunner.connection.driver.prepareHydratedValue(row[`cf${k}`], c),
                ),
            ]),
        );
        return row;
    };
    const orderColumns = [
        'id',
        'subTotal',
        'subTotalWithTax',
        'shipping',
        'shippingWithTax',
        'createdAt',
        ...(schema.hasOrderPlacedAt ? ['orderPlacedAt'] : []),
    ];
    const start = Date.now();
    const ranges = await idRanges(queryRunner, t, options, workers);
    const setupMs = Date.now() - start;
    // When one worker fails, the others stop before their next chunk, and the error is thrown
    // once all of them have stopped.
    let failed = false;
    const settled = await Promise.allSettled(
        ranges.map(async ({ after, to }, w) => {
            const qr = workers === 1 ? queryRunner : queryRunner.connection.createQueryRunner();
            const result = emptyResult();
            const runner = new ChunkRunner(qr, t.withQueryRunner(qr), schema, options, result);
            const limit = options.limit != null ? Math.ceil(options.limit / workers) : Infinity;
            let lastId: ID | undefined = after;
            try {
                while (result.orders < limit && !failed) {
                    const s = Date.now();
                    const params: unknown[] = [];
                    const p = (v: unknown) => t.param(params.push(v) - 1);
                    const id = t.col(t.order, 'id');
                    // Keyset pages on the ID, within the worker's range. A committed chunk has its
                    // `total`, so a resumed run starts with the orders that are left.
                    const orderRows: any[] = await qr.query(
                        `SELECT ${orderColumns.map(c => `${t.col(t.order, c)} AS ${t.esc(c)}`).join(', ')}${customFieldSelect}
                         FROM ${t.table(t.order)}
                         WHERE ${selection(t, options, p)}${lastId != null ? ` AND ${id} > ${p(lastId)}` : ''} AND ${id} <= ${p(to)}
                         ORDER BY ${id} LIMIT ${p(Math.min(chunkSize, limit - result.orders))}`,
                        params,
                    );
                    if (customFieldColumns.length) {
                        orderRows.forEach(withCustomFields);
                    }
                    result.msBreakdown.select += Date.now() - s;
                    if (!orderRows.length) {
                        break;
                    }
                    lastId = orderRows[orderRows.length - 1].id;
                    // A rolled-back sample inside the caller's transaction runs in a savepoint.
                    const own = !options.readOnly && (!nested || !!options.rollback);
                    if (own) {
                        await qr.startTransaction();
                    }
                    try {
                        await runner.run(orderRows);
                        if (own) {
                            if (options.rollback) {
                                await qr.rollbackTransaction();
                            } else {
                                await qr.commitTransaction();
                            }
                        }
                    } catch (e) {
                        if (own) {
                            await qr.rollbackTransaction();
                        }
                        throw e;
                    }
                    options.log?.(`Order pricing backfill, worker ${w}: ${result.orders} orders`);
                }
            } catch (e) {
                // Any failure: the chunk, a page's SELECT, a transaction or the log.
                failed = true;
                throw e;
            } finally {
                if (qr !== queryRunner) {
                    await qr.release();
                }
            }
            return result;
        }),
    );
    const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (rejected) {
        throw rejected.reason;
    }
    const total = mergeResults(
        settled.map(r => (r as PromiseFulfilledResult<OrderPricingBackfillResult>).value),
    );
    total.msBreakdown.setup = setupMs;
    total.seconds = (Date.now() - start) / 1000;
    return total;
}

function mergeResults(results: OrderPricingBackfillResult[]): OrderPricingBackfillResult {
    const total = emptyResult();
    const counts = [
        'orders',
        'lines',
        'shippingLines',
        'surcharges',
        'cancellationLinesConverted',
        'cancellationLinesCreated',
        'cancellationMismatches',
        'clampedCancellations',
        'unvaluedCancellations',
        'estimatedCancellations',
        'estimatedMigrationLines',
        'cancellationsWithoutHistory',
        'ambiguousCancellationTimes',
        'importedOrders',
        'importedShippingLines',
        'repricedCarts',
    ] as const;
    for (const r of results) {
        for (const k of counts) {
            total[k] += r[k];
        }
        for (const k of Object.keys(total.differenceSurcharges) as V3BackfillDifferenceKind[]) {
            total.differenceSurcharges[k] += r.differenceSurcharges[k];
        }
        for (const key of ['differenceBySize', 'differenceByCause', 'violations'] as const) {
            for (const [k, v] of Object.entries(r[key])) {
                total[key][k] = (total[key][k] ?? 0) + v;
            }
        }
        // Loops, not push(...): the lists can hold hundreds of thousands of orders.
        for (const o of r.differenceOrders) {
            total.differenceOrders.push(o);
        }
        for (const o of r.violationOrders) {
            total.violationOrders.push(o);
        }
        for (const k of Object.keys(total.msBreakdown) as Array<keyof typeof total.msBreakdown>) {
            total.msBreakdown[k] += r.msBreakdown[k];
        }
    }
    return total;
}

/**
 * @description
 * Fills the order pricing snapshot of every order whose `total` is null: the orders placed before
 * Vendure 4.0. It uses v3's arithmetic on the stored values and no {@link OrderPricingStrategy},
 * so every value it writes is what v3 showed for the order:
 *
 * - v3.9's quoted line prices and stored tax amounts are kept
 * - v3.9 `CancellationLine` rows get their v4 values, and units cancelled before v3.9 get a new
 *   `CancellationLine` row, older than the line's other rows
 * - an imported order (see `isImportedOrder`) without a shipping line gets one with no
 *   ShippingMethod, from its stored `shipping` and `shippingWithTax`
 * - when the parts of a placed order don't add up to v3's stored `subTotal`, `subTotalWithTax`,
 *   `shipping` and `shippingWithTax`, the difference goes into one surcharge without a source
 *   (read as `INTENT`), so no paid total changes and a later pricing run keeps it: "Imported
 *   order difference" on an imported order, "v3 migration rounding" up to 1 minor unit per tax
 *   line, otherwise "v3 migration difference"
 * - an order that wasn't placed, such as an open cart, gets no such surcharge: its totals become
 *   the sum of its parts, as v3 would have recalculated them on its next change (`repricedCarts`)
 * - `subTotal` becomes the total of the lines only
 * - the orders are `final`, with `pricingMeta` `{ source: 'v3-backfill' }`, or
 *   `{ source: 'v3-import' }` for an imported order
 * - an order whose stored values break an invariant of the snapshot is written as it is, and
 *   counted in the result. A warning lists the rules that are broken, with some of the orders
 * - an order line, a shipping line or a surcharge that belongs to no order (its `orderId` is NULL,
 *   which v3 can leave behind) gets its snapshot values from its own stored list price, adjustments
 *   and tax lines, and is counted in `detachedOrderLines`, `detachedShippingLines` or
 *   `detachedSurcharges`. No row is deleted
 *
 * When `@vendure/v4-upgrade-plugin` backfilled the orders on 3.x, its `v4_upgrade_state` table
 * holds a high-water mark, and the orders that changed at or after it are backfilled again. Their
 * v3 columns must still hold v3 values.
 *
 * It runs in chunks of `chunkSize` orders, one transaction each, on `workers` parallel
 * connections, and can be stopped and run again: it continues with the orders that are left.
 * With more than one worker it can't run inside the migration's transaction, so call it from a
 * migration with `transaction = false`.
 *
 * Run {@link previewOrderPricingBackfill} on a copy of the production database first.
 *
 * @example
 * ```ts
 * export class V4OrderPricingBackfill1700000000000 implements MigrationInterface {
 *     transaction = false as const;
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await backfillOrderPricingSnapshot(queryRunner, { v38RescaleRan: true });
 *     }
 *     public async down(queryRunner: QueryRunner): Promise<any> {}
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function backfillOrderPricingSnapshot(
    queryRunner: QueryRunner,
    options: OrderPricingBackfillOptions = {},
): Promise<OrderPricingBackfillResult> {
    const t = new BackfillTables(queryRunner);
    assertNotNested(queryRunner, t, options);
    await assertBackfillSchema(queryRunner, t);
    const v38 = await v38Cutoff(queryRunner, t, options);
    await assertRescaleRan(queryRunner, t, options, v38);
    const state = await readUpgradeState(queryRunner, t);
    const changed = state ? await markChangedOrders(queryRunner, t, state) : 0;
    const result = await runWorkers(queryRunner, options, v38);
    Object.assign(result, await backfillDetachedRows(queryRunner, t));
    result.ordersChangedSinceMark = changed;
    const since = v38.since;
    result.v38UpgradedAt = since ?? null;
    const d = result.differenceSurcharges;
    options.log?.(
        `Backfilled the pricing snapshot of ${result.orders} order(s) in ${result.seconds.toFixed(1)} s: ` +
            `${result.importedOrders} imported (${result.importedShippingLines} shipping line(s) created), ` +
            `${d.rounding} "${V3_MIGRATION_ROUNDING}", ${d.difference} "${V3_MIGRATION_DIFFERENCE}" and ` +
            `${d.imported} "${IMPORTED_ORDER_DIFFERENCE}" surcharge(s), ` +
            `${result.repricedCarts} unplaced order(s) repriced to their parts, ` +
            `${result.cancellationLinesCreated} CancellationLine row(s) created ` +
            `(${result.cancellationMismatches} mismatched, ${result.clampedCancellations} clamped, ` +
            `${result.estimatedCancellations} estimated, ${result.unvaluedCancellations} unvalued), ` +
            `${result.estimatedMigrationLines} line(s) with an estimated v3.8 migration, ` +
            `${result.violationOrders.length} order(s) with an invariant violation. ` +
            `v3.8 taken as from ${since ? since.toISOString() : v38.ran ? 'now: no order priced on 3.8' : 'never'}.` +
            (result.detachedOrderLines + result.detachedShippingLines + result.detachedSurcharges
                ? ` Priced ${result.detachedOrderLines} order line(s), ${result.detachedShippingLines} ` +
                  `shipping line(s) and ${result.detachedSurcharges} surcharge(s) that belong to no order.`
                : ''),
    );
    const violations = describeViolations(result);
    if (violations) {
        Logger.warn(violations);
    }
    return result;
}

/** The rows that belong to no order, per kind. */
type DetachedRows = Pick<
    OrderPricingBackfillResult,
    'detachedOrderLines' | 'detachedShippingLines' | 'detachedSurcharges'
>;

/** How the rows of one table that belong to no order are found and priced. */
interface DetachedKind {
    metadata: EntityMetadata;
    /** A snapshot column, which has no value until the row is priced. */
    pricedBy: string;
    properties: string[];
    values: (row: any) => Record<string, unknown> & { id: ID };
}

function detachedKinds(t: BackfillTables): Record<keyof DetachedRows, DetachedKind> {
    const listPrice = (row: any) => ({
        id: row.id as ID,
        listPrice: Number(row.listPrice),
        listPriceIncludesTax: !!row.listPriceIncludesTax,
        taxLines: json<StoredTaxLine[]>(row.taxLines),
    });
    const properties = ['id', 'listPrice', 'listPriceIncludesTax', 'taxLines'];
    return {
        detachedOrderLines: {
            metadata: t.line,
            pricedBy: 'linePrice',
            properties: [...properties, 'adjustments', 'initialListPrice', 'quantity', 'orderPlacedQuantity'],
            values: row =>
                v4DetachedOrderLineValues({
                    ...listPrice(row),
                    adjustments: json<Adjustment[]>(row.adjustments),
                    initialListPrice: num(row.initialListPrice) ?? Number(row.listPrice),
                    quantity: Number(row.quantity),
                    orderPlacedQuantity: Number(row.orderPlacedQuantity ?? 0),
                    cancellations: [],
                }),
        },
        detachedShippingLines: {
            metadata: t.shipping,
            pricedBy: 'price',
            properties: [...properties, 'adjustments'],
            values: row =>
                v4DetachedShippingLineValues({
                    ...listPrice(row),
                    adjustments: json<Adjustment[]>(row.adjustments),
                }),
        },
        detachedSurcharges: {
            metadata: t.surcharge,
            pricedBy: 'price',
            properties: [...properties, 'description', 'sku'],
            values: row =>
                v4DetachedSurchargeValues({ ...listPrice(row), description: row.description, sku: row.sku }),
        },
    };
}

/** The condition of the rows of `kind` that belong to no order and have no v4 prices yet. */
function detachedWhere(t: BackfillTables, { metadata, pricedBy }: DetachedKind): string {
    return `${t.col(metadata, 'order')} IS NULL AND ${t.col(metadata, pricedBy)} IS NULL`;
}

/** How many rows of no order are read and written at a time. */
const DETACHED_PAGE_SIZE = 500;

/**
 * Fills the snapshot columns of the order lines, shipping lines and surcharges that belong to no
 * order, which the backfill of the orders never reads. The constraints migration makes these
 * columns NOT NULL, so it would fail on them. Only rows without a price are read, so a run that
 * stopped continues, and a second run changes nothing. No row is deleted.
 */
async function backfillDetachedRows(queryRunner: QueryRunner, t: BackfillTables): Promise<DetachedRows> {
    const filled: DetachedRows = { detachedOrderLines: 0, detachedShippingLines: 0, detachedSurcharges: 0 };
    for (const [key, kind] of Object.entries(detachedKinds(t)) as Array<[keyof DetachedRows, DetachedKind]>) {
        const { metadata } = kind;
        const hasColumn = (property: string) => !!metadata.findColumnWithPropertyName(property);
        const columns = kind.properties
            .filter(hasColumn)
            .map(p => `${t.col(metadata, p)} AS ${t.esc(p)}`)
            .join(', ');
        for (;;) {
            const rows: any[] = await queryRunner.query(
                `SELECT ${columns} FROM ${t.table(metadata)} WHERE ${detachedWhere(t, kind)}
                 ORDER BY ${t.col(metadata, 'id')} LIMIT ${DETACHED_PAGE_SIZE}`,
            );
            if (!rows.length) {
                break;
            }
            const values = rows.map(kind.values);
            await t.update(
                metadata,
                Object.keys(values[0]).filter(k => k !== 'id'),
                values.map(({ id, ...rest }) => ({ id, values: rest })),
            );
            filled[key] += rows.length;
        }
    }
    return filled;
}

/** The number of rows that {@link backfillDetachedRows} fills. Reads only. */
async function countDetachedRows(queryRunner: QueryRunner, t: BackfillTables): Promise<DetachedRows> {
    const count = async (kind: DetachedKind) => {
        const [row] = await queryRunner.query(
            `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(kind.metadata)} WHERE ${detachedWhere(t, kind)}`,
        );
        return Number(row?.count ?? 0);
    };
    const kinds = detachedKinds(t);
    return {
        detachedOrderLines: await count(kinds.detachedOrderLines),
        detachedShippingLines: await count(kinds.detachedShippingLines),
        detachedSurcharges: await count(kinds.detachedSurcharges),
    };
}

/** What breaking each rule of the price snapshot means, by the code in `violations`. */
const VIOLATION_MEANINGS: Record<string, string> = {
    I1: 'An amount is not a whole number of minor units.',
    I2: 'The tax lines do not add up to the difference between the net and the gross price.',
    I3:
        'A promotion raises the price: its action returned a positive amount. v4 refuses to price an Order ' +
        'with such an action, so every change of a cart it applies to fails. Change the action before you ' +
        'start v4, for example into a surcharge.',
    I4: 'The total is not the sum of its parts.',
    I5: 'The tax summary does not add up to the tax of the Order.',
    I7: 'A line or the Order is worth less than 0. v4 refuses a price calculation with this result.',
    C1: 'A cancellation is worth less than 0.',
    C2: 'The parts of a cancellation do not add up to its value.',
};
const VIOLATION_SAMPLE = 5;

/**
 * The breakdown of the orders whose stored values break a rule of the price snapshot: for each rule
 * and part, how often it is broken, some of the orders, and what it means in v4. `undefined` when
 * there are none.
 *
 * @internal
 */
export function describeViolations(
    result: Pick<OrderPricingBackfillResult, 'violationOrders' | 'violations'>,
): string | undefined {
    if (!result.violationOrders.length) {
        return undefined;
    }
    const samples = new Map<string, ID[]>();
    for (const { orderId, violations } of result.violationOrders) {
        for (const key of new Set(violations.map(violationKey))) {
            const sample = samples.get(key) ?? [];
            if (sample.length <= VIOLATION_SAMPLE) {
                samples.set(key, [...sample, orderId]);
            }
        }
    }
    const lines = Object.entries(result.violations)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, times]) => {
            const ids = samples.get(key) ?? [];
            const more = ids.length > VIOLATION_SAMPLE ? ' and others' : '';
            const orders = `${ids.slice(0, VIOLATION_SAMPLE).join(', ')}${more}`;
            return `  ${key}: ${times}, in the orders ${orders}. ${VIOLATION_MEANINGS[key.split(' ')[0]] ?? ''}`.trimEnd();
        });
    return (
        `${result.violationOrders.length} order(s) break a rule of the v4 price snapshot. They are stored ` +
        `as v3 priced them, and v4 reads them. v4 checks the rules again when it prices an Order, such as ` +
        `an open cart or an Order that is modified:\n${lines.join('\n')}`
    );
}

/**
 * `I7 OrderLine:12` and `C2 CancellationLine new of OrderLine 3` count as `I7 OrderLine` and
 * `C2 CancellationLine`.
 */
function violationKey(violation: string): string {
    return violation.split(/[: ]/).slice(0, 2).join(' ');
}

/**
 * @description
 * Reports what {@link backfillOrderPricingSnapshot} would do, and writes nothing: the orders, the
 * imported orders, the orders that would get a difference surcharge, the orders whose stored
 * values break an invariant of the snapshot, and the order lines, shipping lines and surcharges
 * that belong to no order (`detachedOrderLines` and so on). It also writes a sample of `sampleOrders` orders,
 * rolls it back, and estimates from it how long the backfill takes. Run it on a copy of the
 * production database, with the options the migration will use.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function previewOrderPricingBackfill(
    queryRunner: QueryRunner,
    options: OrderPricingBackfillOptions & { sampleOrders?: number } = {},
): Promise<OrderPricingBackfillPreview> {
    const t = new BackfillTables(queryRunner);
    assertNotNested(queryRunner, t, options);
    await assertBackfillSchema(queryRunner, t);
    const v38 = await v38Cutoff(queryRunner, t, options);
    await assertRescaleRan(queryRunner, t, options, v38);
    const state = await readUpgradeState(queryRunner, t);
    const redoSince =
        state?.highWaterMark && state.redoneSince !== state.highWaterMark
            ? new Date(state.highWaterMark)
            : undefined;
    const params: unknown[] = [];
    const [row] = await queryRunner.query(
        `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(t.order)}
         WHERE ${selection(t, { redoSince }, v => t.param(params.push(v) - 1))}`,
        params,
    );
    const ordersToBackfill = Number(row?.count ?? 0);
    const result = await runWorkers(queryRunner, { ...options, redoSince, readOnly: true }, v38);
    result.v38UpgradedAt = v38.since ?? null;
    Object.assign(result, await countDetachedRows(queryRunner, t));
    const sampleOrders = Math.min(options.sampleOrders ?? 20000, ordersToBackfill);
    const sample = sampleOrders
        ? await runWorkers(queryRunner, { ...options, redoSince, rollback: true, limit: sampleOrders }, v38)
        : emptyResult();
    return {
        ordersToBackfill,
        result,
        sample: { orders: sample.orders, seconds: sample.seconds, workers: workerCount(t, options) },
        // The setup (splitting the IDs over the workers) reads every order once, whatever the
        // sample's size, so only the time after it scales with the number of orders.
        estimatedSeconds: sample.orders
            ? sample.msBreakdown.setup / 1000 +
              (ordersToBackfill * (sample.seconds - sample.msBreakdown.setup / 1000)) / sample.orders
            : 0,
    };
}
