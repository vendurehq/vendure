import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import type { QueryRunner } from 'typeorm';

import { isMysqlDatabase, isPostgresDatabase } from '../connection/database-type';

import { MigrationSql } from './migration-sql';
import { readAsInstants } from './v4_0_timestamptz_preview';

// What a v3 database holds that the v4 order pricing migration depends on, read with SQL rather
// than the entity metadata, so the upgrade previews of the CLI can run it against a v3 database.
// The migration itself is in v4_0_order_pricing_backfill.ts and v4_0_upgrade_layout.ts.

/**
 * The OrderLine columns of 3.9 that v4 has no property for: the quote that
 * `calculateLinePrices` gave, and the quantity it covers. The backfill reads them, and the
 * constraints migration drops them. Each has the definition of the v4 column in `definedAs`, made
 * nullable.
 *
 * @internal
 */
export const V39_QUOTE_COLUMNS = [
    { name: 'quotedLinePrice', definedAs: 'initialListPrice' },
    { name: 'quotedQuantity', definedAs: 'quantity' },
] as const;

/** The core entity whose table holds a staging column, as the plugin names it. @internal */
export type LayoutEntity = 'Order' | 'OrderLine' | 'ShippingLine' | 'Surcharge' | 'OrderLineReference';

/** A staging column of the plugin's layout. @internal */
export interface V4UpgradeLayoutColumn {
    entity: LayoutEntity;
    /** The property name in the plugin, from which the naming strategy makes the column name. */
    propertyName: string;
    /** The v4 property that the column becomes. */
    v4Name: string;
    /** 3.x has a column named `v4Name` on the same table, which still holds v3 values. */
    replacesV3Column: boolean;
    /**
     * v4 has no `v4Name` column: the staging column is dropped. Its definition is that of the
     * `definedAs` column.
     */
    dropped?: { definedAs: { entity: LayoutEntity; v4Name: string } };
}

/** The plugin's unique index on the order and the staging `pricingKey`. @internal */
export const V4_UPGRADE_LAYOUT_INDEX = 'IDX_v4_order_line_pricing_key';
/** The plugin's tables. @internal */
export const V4_UPGRADE_LAYOUT_TABLES = ['v4_staged_surcharge', 'v4_upgrade_state'] as const;

const columns = (
    entity: LayoutEntity,
    v4Names: string[],
    replacesV3Column = false,
): V4UpgradeLayoutColumn[] =>
    v4Names.map(v4Name => ({
        entity,
        propertyName: 'v4' + v4Name[0].toUpperCase() + v4Name.slice(1),
        v4Name,
        replacesV3Column,
    }));

/**
 * Layout 1 of `@vendure/v4-upgrade-plugin`. Published layouts never change. Core can't import the plugin,
 * which depends on it, so this is a copy; `v4_0_upgrade_layout.spec.ts` pins it, with the index and
 * the table names, so that a change to it is deliberate.
 */
export const V4_UPGRADE_LAYOUT_1_COLUMNS: readonly V4UpgradeLayoutColumn[] = [
    ...columns('OrderLine', [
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
        'charges',
        'pricingKey',
    ]),
    ...columns('OrderLine', ['adjustments', 'taxLines'], true),
    ...columns('ShippingLine', ['price', 'priceWithTax', 'discountedPrice', 'discountedPriceWithTax']),
    {
        ...columns('ShippingLine', ['charges'])[0],
        dropped: { definedAs: { entity: 'OrderLine', v4Name: 'charges' } },
    },
    ...columns('ShippingLine', ['adjustments', 'taxLines'], true),
    ...columns('Surcharge', ['type', 'source', 'price', 'priceWithTax']),
    ...columns('Surcharge', ['taxLines'], true),
    ...columns('Order', [
        'surchargeTotal',
        'surchargeTotalWithTax',
        'total',
        'totalWithTax',
        'pricingStatus',
        'pricingMeta',
        'pricingProblems',
        'taxSummary',
    ]),
    ...columns('Order', ['subTotal', 'subTotalWithTax', 'shipping', 'shippingWithTax'], true),
    ...columns('OrderLineReference', ['linePrice', 'linePriceWithTax', 'adjustments', 'charges', 'taxLines']),
];

/** The table of each layout entity. The cancellation columns are on `order_line_reference`. */
const LAYOUT_TABLES: Record<LayoutEntity, string> = {
    Order: 'order',
    OrderLine: 'order_line',
    ShippingLine: 'shipping_line',
    Surcharge: 'surcharge',
    OrderLineReference: 'order_line_reference',
};

/**
 * @description
 * The result of {@link previewOrderPricingUpgrade}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderPricingUpgradePreview {
    /** The Orders, which the order pricing backfill converts. */
    orders: number;
    /**
     * The shipping lines that belong to no Order (their `orderId` is NULL, which v3 can leave
     * behind). The backfill fills their price columns too, from their own stored values.
     */
    detachedShippingLines: number;
    /**
     * The order lines that belong to no Order, which v3 can leave behind when a line is removed from
     * a cart. The backfill fills their price columns too. It deletes none.
     */
    detachedOrderLines: number;
    /** The surcharges that belong to no Order, which the backfill also fills. */
    detachedSurcharges: number;
    /**
     * Whether the database ran Vendure 3.8 (its `order` table has `pricingUpdatedAt`), and the
     * order lines which were partly cancelled before 3.8 with an item promotion. For those, the
     * generated migration needs to know whether the 3.8 migration
     * `rescaleOrderLinePromotionAdjustments()` ran: its `v38RescaleRan` option.
     */
    v38: { ran: boolean; rescaledLines: number };
    /** Whether the `order_line` table has the quote columns of 3.9, which the backfill reads. */
    v39QuoteColumns: boolean;
    /**
     * The staging columns of `@vendure/v4-upgrade-plugin`. `layout` is `1` when the database has
     * every part of its layout 1, and `undefined` when it has none. `missing` lists the parts of
     * a layout which is only partly there: the generated migration refuses it. `stagedOrders`
     * counts the Orders which the plugin has already converted.
     */
    upgradePlugin: { layout: 1 | undefined; missing: string[]; stagedOrders: number };
}

/**
 * @description
 * Reads what the v4 order pricing migration depends on, without the entity metadata: the number
 * of Orders, and of order lines, shipping lines and surcharges that belong to no Order, whether the
 * database ran 3.8 and which lines need the `v38RescaleRan` decision, the quote columns of 3.9, and the staging columns of `@vendure/v4-upgrade-plugin`. It changes
 * nothing. It assumes the default naming strategy. How long the backfill takes is only known by
 * running it on a copy, with {@link previewOrderPricingBackfill}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function previewOrderPricingUpgrade(
    queryRunner: QueryRunner,
): Promise<OrderPricingUpgradePreview> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const count = async (query: string, parameters = {}) =>
        Number((await sql.rows<{ n: unknown }>(query, parameters))[0]?.n ?? 0);
    const orderColumns = await sql.columns('order');
    const ran = orderColumns.includes('pricingUpdatedAt');
    // A row the backfill already priced (it has the v4 price) is left out
    const detached = async (table: string, priceColumn: string) => {
        const unpriced = (await sql.columns(table)).includes(priceColumn)
            ? ` AND ${esc(priceColumn)} IS NULL`
            : '';
        return count(
            `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)} WHERE ${esc('orderId')} IS NULL${unpriced}`,
        );
    };
    return {
        orders: await count(`SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('order')}`),
        detachedShippingLines: await detached('shipping_line', 'price'),
        detachedOrderLines: await detached('order_line', 'linePrice'),
        detachedSurcharges: await detached('surcharge', 'price'),
        v38: { ran, rescaledLines: ran ? await countRescaledLines(sql) : 0 },
        v39QuoteColumns: (await sql.columns('order_line')).includes(V39_QUOTE_COLUMNS[0].name),
        upgradePlugin: await readUpgradePluginLayout(sql, orderColumns),
    };
}

/**
 * The lines which the 3.8 rescale changed, as `findV38RescaledLines()` counts them with the entity
 * metadata: reduced, with an item promotion, and cancelled before 3.8, which is before the first
 * `pricingUpdatedAt` of an Order, or at any time when no Order has one. Both dates are read as the
 * instants that the v4 backfill compares, after the timestamptz migration on Postgres: pre-v4
 * Vendure wrote `history_entry.createdAt` in the session timezone of the database and
 * `pricingUpdatedAt` in the timezone of the server process.
 */
async function countRescaledLines(sql: MigrationSql): Promise<number> {
    const { esc, tbl, queryRunner } = sql;
    const pricedAt = await readAsInstants(queryRunner, sql.qualified('order'), 'pricingUpdatedAt', false);
    const cancelledAt = await readAsInstants(queryRunner, sql.qualified('history_entry'), 'createdAt', true);
    const since = toWholeSecondSql(
        sql,
        `(SELECT MIN(${pricedAt(esc('pricingUpdatedAt'))}) FROM ${tbl('order')})`,
    );
    const [row] = await sql.rows<{ n: unknown }>(
        `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('order_line')} ol
         WHERE ol.${esc('quantity')} > 0 AND ol.${esc('quantity')} < ol.${esc('orderPlacedQuantity')}
           AND ol.${esc('adjustments')} LIKE '%"type":"PROMOTION"%'
           AND (
               EXISTS (SELECT 1 FROM ${tbl('history_entry')} h
                   WHERE h.${esc('orderId')} = ol.${esc('orderId')} AND h.${esc('type')} = :cancellation
                   AND (${since} IS NULL OR ${cancelledAt(`h.${esc('createdAt')}`)} < ${since}))
               OR (
                   NOT EXISTS (SELECT 1 FROM ${tbl('history_entry')} h
                       WHERE h.${esc('orderId')} = ol.${esc('orderId')} AND h.${esc('type')} = :cancellation)
                   AND NOT EXISTS (SELECT 1 FROM ${tbl('order_modification')} m
                       WHERE m.${esc('orderId')} = ol.${esc('orderId')})
               )
           )`,
        { cancellation: HistoryEntryType.ORDER_CANCELLATION },
    );
    return Number(row?.n ?? 0);
}

/**
 * The date of the expression truncated to the second, as the backfill truncates its 3.8 cutoff
 * (`v38Cutoff()`): on SQLite, v3 writes `history_entry.createdAt` to the second, while
 * `pricingUpdatedAt` has milliseconds.
 */
function toWholeSecondSql(sql: MigrationSql, expression: string): string {
    const type = sql.queryRunner.connection.options.type;
    if (isPostgresDatabase(type)) {
        return `date_trunc('second', ${expression})`;
    }
    if (isMysqlDatabase(type)) {
        return `CAST(DATE_FORMAT(${expression}, '%Y-%m-%d %H:%i:%s') AS DATETIME)`;
    }
    // SQLite stores dates as text, which compares in order
    return `strftime('%Y-%m-%d %H:%M:%S', ${expression})`;
}

async function readUpgradePluginLayout(
    sql: MigrationSql,
    orderColumns: string[],
): Promise<OrderPricingUpgradePreview['upgradePlugin']> {
    const found: string[] = [];
    const missing: string[] = [];
    const tables = new Map<string, Awaited<ReturnType<QueryRunner['getTable']>>>();
    for (const table of new Set(Object.values(LAYOUT_TABLES))) {
        tables.set(table, await sql.queryRunner.getTable(sql.qualified(table)));
    }
    for (const c of V4_UPGRADE_LAYOUT_1_COLUMNS) {
        const table = LAYOUT_TABLES[c.entity];
        (tables.get(table)?.findColumnByName(c.propertyName) ? found : missing).push(
            `${sql.qualified(table)}.${c.propertyName}`,
        );
    }
    const hasIndex = !!tables.get('order_line')?.indices.some(i => i.name === V4_UPGRADE_LAYOUT_INDEX);
    (hasIndex ? found : missing).push(`the index ${V4_UPGRADE_LAYOUT_INDEX}`);
    for (const name of V4_UPGRADE_LAYOUT_TABLES) {
        ((await sql.hasTable(name)) ? found : missing).push(`the table ${sql.qualified(name)}`);
    }
    if (!found.length) {
        return { layout: undefined, missing: [], stagedOrders: 0 };
    }
    const { esc, tbl } = sql;
    const stagedOrders = orderColumns.includes('v4Total')
        ? Number(
              (
                  await sql.rows<{ n: unknown }>(
                      `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('order')} WHERE ${esc('v4Total')} IS NOT NULL`,
                  )
              )[0]?.n ?? 0,
          )
        : 0;
    return { layout: missing.length ? undefined : 1, missing, stagedOrders };
}
