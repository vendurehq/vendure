import type { QueryRunner } from 'typeorm';

import { isPostgresDatabase } from '../connection/database-type';
import { isUtcTimezone } from '../connection/timezone-utils';

// The read-only part of the v4.0 timestamptz migration: the columns it converts and the timezone
// offset the orders show. `previewTimestamptzMigrationFromSchema()` finds the columns from the
// information schema rather than from the entity metadata, so the upgrade previews of the CLI can
// run it against a v3 database. The conversion is in v4_0_timestamptz.ts.

/**
 * @description
 * One column that {@link migrateTimestampColumnsToTimestamptz} converts.
 *
 * @docsCategory migration
 */
export interface TimestampColumnToMigrate {
    /** The Postgres schema of the table. */
    schema: string;
    table: string;
    column: string;
    /**
     * `true` for `createdAt`, `updatedAt` and other columns that the database fills with `now()` /
     * `CURRENT_TIMESTAMP`. Pre-v4 these hold wall-clock time in the **Postgres session** timezone.
     * All other columns hold wall-clock time in the **Node.js process** timezone.
     */
    filledByDatabase: boolean;
    precision?: number;
}

/**
 * @description
 * The result of {@link previewTimestamptzMigration}.
 *
 * @docsCategory migration
 */
export interface TimestamptzMigrationPreview {
    /** The current session timezone of the migration connection. */
    sessionTimezone: string;
    columns: TimestampColumnToMigrate[];
    /**
     * For each month, the median difference between `order.orderPlacedAt` (written in the process
     * timezone) and the `createdAt` of the order's first payment (written by the database in the
     * session timezone, a few milliseconds earlier). The difference is the offset of the process
     * timezone minus the offset of the session timezone, in hours. `0` everywhere means both were
     * the same. A value that changes with daylight saving time (e.g. `1` in winter and `2` in
     * summer) identifies a zone such as Europe/Vienna.
     */
    offsetByMonth: Array<{
        month: string;
        hours: number;
        orders: number;
        /**
         * `false` when the median is not close to a whole quarter hour within ±14 hours, which a
         * timezone offset would be. That happens when payments are not created as the order is
         * placed, e.g. with an `OrderPlacedStrategy` which places orders before payment. Such months
         * are not checked.
         */
        conclusive: boolean;
    }>;
}

/**
 * The tables of `Order.orderPlacedAt` and `Payment.createdAt`, while both columns are `timestamp`.
 *
 * @internal
 */
export interface OffsetTables {
    order?: { schema: string; table: string };
    payment?: { schema: string; table: string };
}

/**
 * @description
 * {@link previewTimestamptzMigration} for a database whose entity metadata is not loaded, such as
 * a v3 database read by the upgrade preview of the CLI. It lists every `timestamp without time
 * zone` column of the tables with the `entityPrefix` in the schema of the connection, as the
 * information schema shows them, and estimates the timezone offset from the `order` and `payment`
 * tables. A Date column which an entity declares with an explicit `timestamp` type is listed too,
 * though the conversion leaves it: the generated migration decides with the v4 entity metadata.
 * Changes nothing. An empty preview on databases other than Postgres.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function previewTimestamptzMigrationFromSchema(
    queryRunner: QueryRunner,
): Promise<TimestamptzMigrationPreview> {
    if (!isPostgresDatabase(queryRunner.connection.options.type)) {
        return { sessionTimezone: 'UTC', columns: [], offsetByMonth: [] };
    }
    const options = queryRunner.connection.options as { schema?: string; entityPrefix?: string };
    const prefix = options.entityPrefix ?? '';
    const [{ schema: currentSchema }] = await queryRunner.query(`SELECT current_schema() AS schema`);
    const schema: string = options.schema ?? currentSchema;
    const rows: Array<{
        table_name: string;
        column_name: string;
        column_default: string | null;
        datetime_precision: number | null;
    }> = await queryRunner.query(
        `SELECT c.table_name, c.column_name, c.column_default, c.datetime_precision
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
         WHERE c.table_schema = $1 AND c.data_type = 'timestamp without time zone'
           AND t.table_type = 'BASE TABLE'`,
        [schema],
    );
    const columns: TimestampColumnToMigrate[] = rows
        .filter(row => row.table_name.startsWith(prefix))
        .map(row => ({
            schema,
            table: row.table_name,
            column: row.column_name,
            // The columns which TypeORM's @CreateDateColumn and @UpdateDateColumn declare with a
            // default of now(), as the database fills them
            filledByDatabase: /^(now\(\)|CURRENT_TIMESTAMP)/i.test(row.column_default ?? ''),
            ...(row.datetime_precision != null && row.datetime_precision !== 6
                ? { precision: row.datetime_precision }
                : {}),
        }))
        .sort((a, b) => `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`));
    const [{ tz: sessionTimezone }] = await queryRunner.query(`SELECT current_setting('TimeZone') AS tz`);
    const offsetByMonth = await measureOffsetByMonth(queryRunner, {
        order: columns.find(c => c.table === `${prefix}order` && c.column === 'orderPlacedAt'),
        payment: columns.find(c => c.table === `${prefix}payment` && c.column === 'createdAt'),
    });
    return { sessionTimezone, columns, offsetByMonth };
}

/**
 * Per month, the median of `orderPlacedAt - first payment createdAt` in hours, rounded to 15 minutes.
 * Both columns must still be `timestamp`.
 *
 * @internal
 */
export async function measureOffsetByMonth(
    queryRunner: QueryRunner,
    { order, payment }: OffsetTables,
): Promise<TimestamptzMigrationPreview['offsetByMonth']> {
    if (!order || !payment) {
        return [];
    }
    const orderTable = `${quoteIdent(order.schema)}.${quoteIdent(order.table)}`;
    const paymentTable = `${quoteIdent(payment.schema)}.${quoteIdent(payment.table)}`;
    const rows: Array<{ month: string; seconds: string; orders: string }> = await queryRunner.query(
        `SELECT to_char(date_trunc('month', o."orderPlacedAt"), 'YYYY-MM') AS month,
                percentile_cont(0.5) WITHIN GROUP (
                    ORDER BY extract(epoch FROM (o."orderPlacedAt" - p."createdAt"))
                ) AS seconds,
                count(*) AS orders
         FROM ${orderTable} o
         JOIN (SELECT "orderId", min("createdAt") AS "createdAt" FROM ${paymentTable} GROUP BY "orderId") p
           ON p."orderId" = o.id
         WHERE o."orderPlacedAt" IS NOT NULL
         GROUP BY 1 ORDER BY 1`,
    );
    return rows.map(r => {
        const seconds = Number(r.seconds);
        const hours = Math.round((seconds / 3600) * 4) / 4;
        return {
            month: r.month,
            hours,
            orders: Number(r.orders),
            conclusive:
                Math.abs(seconds - hours * 3600) <= MAX_SECONDS_FROM_QUARTER_HOUR && Math.abs(hours) <= 14,
        };
    });
}

/** Payments are created a few milliseconds to seconds before the order is placed. @internal */
export const MAX_SECONDS_FROM_QUARTER_HOUR = 120;

/** @internal */
export function quoteIdent(value: string) {
    return `"${value.replace(/"/g, '""')}"`;
}

/** @internal */
export function quoteLiteral(value: string) {
    return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Node.js (ICU) reports some zones by their old names, e.g. `Asia/Calcutta`. Recent tzdata builds
 * of Postgres no longer know these.
 */
const ICU_LEGACY_ZONES: Record<string, string> = {
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Rangoon': 'Asia/Yangon',
    'Europe/Kiev': 'Europe/Kyiv',
    'Atlantic/Faeroe': 'Atlantic/Faroe',
    'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
    'Pacific/Truk': 'Pacific/Chuuk',
    'Pacific/Ponape': 'Pacific/Pohnpei',
};

/**
 * Checks the name against `pg_timezone_names` rather than trying it, because a failed query would
 * abort the migration's transaction.
 *
 * @internal
 */
export async function resolveZone(queryRunner: QueryRunner, zone: string): Promise<string> {
    if (isUtcTimezone(zone)) {
        return 'UTC';
    }
    for (const candidate of [zone, ICU_LEGACY_ZONES[zone]].filter(Boolean)) {
        const rows = await queryRunner.query(`SELECT 1 FROM pg_timezone_names WHERE name = $1`, [candidate]);
        if (rows.length) {
            return candidate;
        }
    }
    throw new Error(`"${zone}" is not a timezone known to Postgres (see pg_timezone_names).`);
}

/**
 * `col AT TIME ZONE zone`, except for wall-clock times which occur twice (the repeated hour when
 * daylight saving time ends). For those, Postgres picks the later instant, but node-postgres (and
 * so pre-v4 Vendure) read them as the earlier one. This picks the earlier one, so that no value
 * changes from what Vendure showed before the migration. Assumes a DST shift of one hour.
 *
 * @internal
 */
export function wallTimeToInstant(col: string, zone: string) {
    const z = quoteLiteral(zone);
    const later = `(${col} AT TIME ZONE ${z})`;
    return `CASE WHEN ((${later} - interval '1 hour') AT TIME ZONE ${z}) = ${col} THEN ${later} - interval '1 hour' ELSE ${later} END`;
}

/**
 * Reads the dates of a column as instants, as {@link migrateTimestampColumnsToTimestamptz} converts
 * them with its default zones, so that a query on a database which has not been converted yet
 * compares the same instants as it does after the conversion. Returns a function which wraps an
 * SQL expression of the column's values: on Postgres, while the column is `timestamp without time
 * zone`, it gives the `timestamptz` of the wall-clock time in the zone that wrote the value. That
 * is the session timezone for a column which the database fills (`filledByDatabase`, such as
 * `createdAt`), and the timezone of this process for the others. Other columns and databases keep
 * the expression, as does a zone that Postgres does not know.
 *
 * Pre-v4 Vendure wrote the two kinds of column in different zones, so a comparison of their raw
 * values is off by the difference of the two zones when they differ.
 *
 * @internal
 */
export async function readAsInstants(
    queryRunner: QueryRunner,
    tablePath: string,
    column: string,
    filledByDatabase: boolean,
): Promise<(expression: string) => string> {
    const keep = (expression: string) => expression;
    if (!isPostgresDatabase(queryRunner.connection.options.type)) {
        return keep;
    }
    const [schema, table] = tablePath.includes('.') ? tablePath.split('.') : [undefined, tablePath];
    const rows: Array<{ data_type: string }> = await queryRunner.query(
        `SELECT data_type FROM information_schema.columns
         WHERE table_schema = COALESCE($1::text, current_schema()) AND table_name = $2 AND column_name = $3`,
        [schema ?? null, table, column],
    );
    if (rows[0]?.data_type !== 'timestamp without time zone') {
        return keep;
    }
    const [{ tz: sessionTimezone }] = await queryRunner.query(`SELECT current_setting('TimeZone') AS tz`);
    let zone: string;
    try {
        zone = await resolveZone(
            queryRunner,
            filledByDatabase ? sessionTimezone : Intl.DateTimeFormat().resolvedOptions().timeZone,
        );
    } catch {
        // A zone that Postgres does not list, such as a POSIX zone: the timestamptz conversion
        // refuses it and needs the zones as options, so the raw values are as good a guess here
        return keep;
    }
    return expression => wallTimeToInstant(`(${expression})`, zone);
}
