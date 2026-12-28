/* eslint-disable no-console */
// One-time v4.0 migration helper: converts Postgres `timestamp` columns to `timestamptz`.
// It is exported from `@vendure/core/upgrade` for all of 4.x, because user migrations import it
// directly, and removed in 5.0. Every function is a no-op on a
// database that has already been migrated, and on databases other than Postgres.
import { DataSource, QueryRunner } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { EntityMetadata } from 'typeorm/metadata/EntityMetadata';

import { Logger } from '../config/logger/vendure-logger';
import { isPostgresDatabase } from '../connection/database-type';
import { isUtcTimezone } from '../connection/timezone-utils';
import { isConvertedTimestampColumn } from '../entity/set-timestamp-column-types';

import {
    currentProcessTimezone,
    findPartitionKeyColumns,
    findTimezoneMismatches,
    measureOffsetByMonth,
    type OffsetTables,
    previewConversion,
    quoteIdent,
    quoteLiteral,
    resolveZone,
    type TimestampColumnToMigrate,
    type TimestamptzMigrationPreview,
    wallTimeToInstant,
} from './v4_0_timestamptz_preview';

/**
 * @description
 * Options for {@link migrateTimestampColumnsToTimestamptz}.
 *
 * @docsCategory migration
 */
export interface TimestamptzMigrationOptions {
    /**
     * The IANA timezone that the Vendure server and worker processes ran in (their `TZ`
     * environment variable) while they wrote the existing data, e.g. `'UTC'` or `'Europe/Vienna'`.
     * The values of `Date` columns such as `Order.orderPlacedAt` are wall-clock times in this zone.
     *
     * @default the timezone of the process running the migration, which is usually the same
     * deployment as the server
     */
    processTimezone?: string;
    /**
     * The Postgres session timezone (`SHOW timezone`, usually the server's `timezone` setting) while
     * the existing data was written. The values of `createdAt` and `updatedAt` are wall-clock times
     * in this zone, because Postgres fills them with `now()`.
     *
     * @default the session timezone of the migration connection when the helper is called
     */
    databaseTimezone?: string;
    /**
     * Sets `lock_timeout` for the migration. Each table is locked (`ACCESS EXCLUSIVE`) while it is
     * converted. A timeout makes the migration fail rather than queue behind long-running queries.
     *
     * @default undefined (no timeout)
     */
    lockTimeout?: string;
    /**
     * Before changing anything, checks the two timezones against your orders: for each month
     * with at least 3 orders, `orderPlacedAt` (written in the process timezone) must be as far
     * from the `createdAt` of the order's first payment (written in the database timezone) as the
     * two zones are apart. Throws if any month disagrees, because the conversion would then shift
     * the values. Set to `false` only once you have checked the zones some other way.
     *
     * @default true
     */
    verify?: boolean;
    /**
     * The tables to leave as they are, by name or as `schema.table`. Postgres cannot change the type
     * of a column in the key of a partitioned table, so the helper throws for such a table before it
     * changes anything. Convert it by hand in the migration, before this helper runs, or list it here
     * and convert it later. Until then its dates keep the v3 behaviour, and Vendure logs a warning on
     * startup.
     *
     * @default []
     * @since 4.0.0
     */
    skipTables?: string[];
    /**
     * Logs each statement and its duration.
     *
     * @default true
     */
    log?: boolean;
}

/** What to do about the columns of {@link findTimestampColumnsDeclaredAsTimestamp}. @internal */
export const DECLARED_AS_TIMESTAMP_HINT =
    'If the entity is a copy of one of a published plugin, declare its dates with `type: Date`, as the ' +
    'plugin does, or replace the copy with the plugin. Then run "vendure migrate generate", which writes ' +
    'the migration that converts the columns.';

type ColumnWithMetadata = TimestampColumnToMigrate & {
    metadata: EntityMetadata;
    columnMetadata: ColumnMetadata;
};

/**
 * @description
 * Lists the columns which are `timestamptz` in the current entity metadata but still
 * `timestamp without time zone` in the database. These are the columns which
 * {@link migrateTimestampColumnsToTimestamptz} converts.
 *
 * @docsCategory migration
 */
export async function findTimestampColumnsToMigrate(
    queryRunner: QueryRunner,
): Promise<TimestampColumnToMigrate[]> {
    return (await findColumns(queryRunner, 'timestamp without time zone')).map(stripMetadata);
}

/**
 * The timestamptz columns of the entity metadata whose database type is `dataType`, in the schema
 * of their own entity (`dbConnectionOptions.schema` / `@Entity({ schema })`), not the session's
 * `search_path`: TypeORM qualifies table paths instead of setting `search_path`.
 */
async function findColumns(
    queryRunner: QueryRunner,
    dataType: string,
    declared: (column: ColumnMetadata) => boolean = isTimestamptz,
): Promise<ColumnWithMetadata[]> {
    const connection = queryRunner.connection;
    if (!isPostgresDatabase(connection.options.type)) {
        return [];
    }
    const currentSchema: string = (await queryRunner.query(`SELECT current_schema() AS schema`))[0].schema;
    const driverSchema: string | undefined = (connection.driver as { schema?: string }).schema;
    const rows: Array<{ table_schema: string; table_name: string; column_name: string }> =
        await queryRunner.query(
            `SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE data_type = $1`,
            [dataType],
        );
    const actual = new Set(rows.map(r => `${r.table_schema}.${r.table_name}.${r.column_name}`));
    const result: ColumnWithMetadata[] = [];
    const seen = new Set<string>();
    for (const metadata of connection.entityMetadatas) {
        if (metadata.tableType === 'view') {
            continue;
        }
        const schema = metadata.schema ?? driverSchema ?? currentSchema;
        for (const column of metadata.columns) {
            if (!declared(column)) {
                continue;
            }
            const key = `${schema}.${metadata.tableName}.${column.databaseName}`;
            if (!actual.has(key) || seen.has(key)) {
                continue;
            }
            seen.add(key);
            result.push({
                schema,
                table: metadata.tableName,
                column: column.databaseName,
                // TypeORM fills @DeleteDateColumn with CURRENT_TIMESTAMP on soft delete. Vendure's own
                // `deletedAt` columns are plain Date columns, written by the application.
                filledByDatabase: column.isCreateDate || column.isUpdateDate || column.isDeleteDate,
                precision: column.precision ?? undefined,
                metadata,
                columnMetadata: column,
            });
        }
    }
    return result.sort((a, b) =>
        `${a.schema}.${a.table}.${a.column}`.localeCompare(`${b.schema}.${b.table}.${b.column}`),
    );
}

/** The tables of `Order.orderPlacedAt` and `Payment.createdAt` while both columns are still `timestamp`. */
function orderAndPaymentTables(columns: ColumnWithMetadata[]): OffsetTables {
    return {
        order: columns.find(c => c.metadata.name === 'Order' && c.column === 'orderPlacedAt'),
        payment: columns.find(c => c.metadata.name === 'Payment' && c.column === 'createdAt'),
    };
}

function stripMetadata({
    metadata,
    columnMetadata,
    ...column
}: ColumnWithMetadata): TimestampColumnToMigrate {
    return column;
}

/**
 * Runs `fn` with the date columns which are still `timestamp` in the database declared as
 * `timestamp` in the entity metadata, and returns them with the result of `fn`. A schema diff made
 * by `fn` then leaves these columns to {@link migrateTimestampColumnsToTimestamptz}, instead of
 * dropping and re-adding them, which deletes their dates. `declaredAsTimestamp` has the columns that
 * the helper leaves, see {@link findTimestampColumnsDeclaredAsTimestamp}.
 *
 * @internal
 */
export async function withUnconvertedTimestampColumns<T>(
    dataSource: DataSource,
    fn: () => Promise<T>,
): Promise<{
    result: T;
    columns: TimestampColumnToMigrate[];
    declaredAsTimestamp: TimestampColumnToMigrate[];
}> {
    const queryRunner = dataSource.createQueryRunner();
    let columns: ColumnWithMetadata[];
    let declaredAsTimestamp: TimestampColumnToMigrate[];
    try {
        columns = await findColumns(queryRunner, 'timestamp without time zone');
        declaredAsTimestamp = await findTimestampColumnsDeclaredAsTimestamp(queryRunner);
    } finally {
        await queryRunner.release();
    }
    // findColumns() lists each table column once, but entities which share a table (single table
    // inheritance) each have their own metadata of it, and the schema builder may read any of them.
    const keys = new Set(columns.map(c => `${c.metadata.tablePath}.${c.column}`));
    const saved = dataSource.entityMetadatas
        .flatMap(metadata => metadata.columns.map(column => ({ metadata, column })))
        .filter(
            ({ metadata, column }) =>
                isTimestamptz(column) && keys.has(`${metadata.tablePath}.${column.databaseName}`),
        )
        .map(({ column }) => ({ column, type: column.type }));
    for (const { column } of saved) {
        column.type = 'timestamp';
    }
    try {
        return { result: await fn(), columns: columns.map(stripMetadata), declaredAsTimestamp };
    } finally {
        for (const { column, type } of saved) {
            column.type = type;
        }
    }
}

/**
 * @description
 * Lists the columns which the entity metadata declares as `timestamp` but which are `timestamptz` in
 * the database, e.g. after switching `EntityOptions.timestampColumnType` back to `'timestamp'`
 * without reverting the migration. Synchronizing would drop and re-add them.
 *
 * @internal
 */
export async function findTimestamptzColumnsDeclaredAsTimestamp(
    queryRunner: QueryRunner,
): Promise<TimestampColumnToMigrate[]> {
    return (await findColumns(queryRunner, 'timestamp with time zone', isTimestamp(queryRunner))).map(
        stripMetadata,
    );
}

/**
 * Lists the `timestamp` columns whose entity declares that type itself, which the conversion leaves.
 * A project that copied a plugin into its source can declare them so, while the published plugin
 * uses `timestamptz`: with the published one, the columns no longer match.
 *
 * @internal
 */
export async function findTimestampColumnsDeclaredAsTimestamp(
    queryRunner: QueryRunner,
): Promise<TimestampColumnToMigrate[]> {
    return (await findColumns(queryRunner, 'timestamp without time zone', isTimestamp(queryRunner))).map(
        stripMetadata,
    );
}

/** Tells whether the entity metadata declares a column as `timestamp`. */
function isTimestamp({ connection }: QueryRunner) {
    return (column: ColumnMetadata) =>
        connection.driver.normalizeType(column) === 'timestamp without time zone';
}

function isTimestamptz(column: ColumnMetadata) {
    return column.type === 'timestamptz' || column.type === 'timestamp with time zone';
}

/**
 * @description
 * Converts the Postgres `timestamp` columns of all entities to `timestamptz`. Needed when upgrading
 * an existing Postgres database to Vendure v4, which uses `timestamptz` by default (see
 * `EntityOptions.timestampColumnType`).
 *
 * :::danger
 * Call this helper **instead of** the `ALTER TABLE ... DROP COLUMN` / `ADD COLUMN` statements that
 * TypeORM generates for this change. Those statements delete every stored date.
 * :::
 *
 * A `timestamp` value has no timezone. Pre-v4 Vendure wrote two kinds of value into these columns:
 *
 * - `createdAt`, `updatedAt` and other database-filled columns hold wall-clock time in the Postgres
 *   **session** timezone (`databaseTimezone`).
 * - All other dates (e.g. `orderPlacedAt`, `deletedAt`, custom fields) hold wall-clock time in the
 *   timezone of the **Node.js process** (`processTimezone`).
 *
 * If both were UTC (the recommended setup, and the default of most containers and managed
 * databases), pass `'UTC'`. Then Postgres (12+) changes the type without rewriting the tables.
 * Otherwise every table with such a column is rewritten once, under an `ACCESS EXCLUSIVE` lock.
 *
 * The helper must run inside a transaction, which is the default for migrations
 * (`migrationsTransactionMode: 'each'` or `'all'`). It changes the session's `timezone` and
 * `lock_timeout` while it runs, and restores them afterwards.
 *
 * Use {@link previewTimestamptzMigration} first to see which columns change and to check the
 * timezones against your data.
 *
 * @example
 * ```ts
 * import { migrateTimestampColumnsToTimestamptz, revertTimestamptzMigration } from '\@vendure/core/upgrade';
 *
 * export class Timestamptz1700000000000 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner) {
 *         await migrateTimestampColumnsToTimestamptz(queryRunner);
 *     }
 *     public async down(queryRunner: QueryRunner) {
 *         await revertTimestamptzMigration(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateTimestampColumnsToTimestamptz(
    queryRunner: QueryRunner,
    options: TimestamptzMigrationOptions = {},
): Promise<TimestampColumnToMigrate[]> {
    const findUnconverted = async () =>
        withoutSkippedTables(await findColumns(queryRunner, 'timestamp without time zone'), options);
    if (!(await findUnconverted()).length) {
        return [];
    }
    await lockConversion(queryRunner);
    // Listed again under the lock: another process (e.g. the worker next to the server) may have
    // converted the columns meanwhile, and converting them twice would shift the values.
    const columns = await findUnconverted();
    if (!columns.length) {
        return [];
    }
    await convertColumns(queryRunner, options, columns, 'with time zone');
    const left = await findTimestampColumnsDeclaredAsTimestamp(queryRunner);
    if (left.length) {
        Logger.warn(
            `${left.length} date column(s) stay "timestamp", because their entity declares that type: ` +
                `${left.map(c => `${c.table}.${c.column}`).join(', ')}. ${DECLARED_AS_TIMESTAMP_HINT}`,
        );
    }
    return columns.map(stripMetadata);
}

/**
 * @description
 * The reverse of {@link migrateTimestampColumnsToTimestamptz}, for the `down()` method of the
 * migration. Converts the columns which Vendure made `timestamptz` back to `timestamp`, as
 * wall-clock time in the same zones. Columns which an entity declares as `timestamptz` itself are
 * left alone. Like the migration, it must run inside a transaction.
 *
 * Which columns Vendure converted is recorded when the Vendure config is loaded (as `vendure migrate`
 * does), so call it from a migration run by Vendure, not from a bare TypeORM DataSource.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function revertTimestamptzMigration(
    queryRunner: QueryRunner,
    options: TimestamptzMigrationOptions = {},
): Promise<void> {
    const findConverted = async () =>
        withoutSkippedTables(await findColumns(queryRunner, 'timestamp with time zone'), options).filter(c =>
            isConvertedTimestampColumn(c.columnMetadata.target, c.columnMetadata.propertyName),
        );
    if (!(await findConverted()).length) {
        return;
    }
    await lockConversion(queryRunner);
    const columns = await findConverted();
    if (!columns.length) {
        return;
    }
    await convertColumns(queryRunner, options, columns, 'without time zone');
}

/**
 * Serializes conversions across processes, until the end of the transaction. Requires one.
 */
async function lockConversion(queryRunner: QueryRunner) {
    if (!queryRunner.isTransactionActive) {
        // `SET LOCAL` and transaction-level advisory locks have no effect outside a transaction.
        throw new Error(
            'The timestamptz migration must run inside a transaction. Use migrationsTransactionMode ' +
                "'each' or 'all', or call queryRunner.startTransaction() first.",
        );
    }
    await queryRunner.query(`SELECT pg_advisory_xact_lock(hashtext('vendure:timestamptz-migration'))`);
}

function withoutSkippedTables(
    columns: ColumnWithMetadata[],
    { skipTables = [] }: TimestamptzMigrationOptions,
) {
    return columns.filter(
        c => !skipTables.includes(c.table) && !skipTables.includes(`${c.schema}.${c.table}`),
    );
}

/** Throws for the tables whose partition key has one of the columns, which Postgres cannot convert. */
async function assertNoPartitionKeyColumns(
    queryRunner: QueryRunner,
    columns: ColumnWithMetadata[],
    to: 'with time zone' | 'without time zone',
) {
    const inKey = await findPartitionKeyColumns(queryRunner, columns);
    if (inKey.length) {
        const tables = inKey.map(c => `${quoteIdent(c.schema)}.${quoteIdent(c.table)} (${c.column})`);
        const refusal =
            `These tables are partitioned by a date column, whose type Postgres cannot change: ` +
            `${tables.join(', ')}. Nothing was converted. `;
        if (to === 'without time zone') {
            throw new Error(
                `${refusal}To go back to v3, restore the backup. Or convert each table by hand in down() before ` +
                    `the helper runs, or pass it in skipTables.`,
            );
        }
        throw new Error(
            `${refusal}Convert each table in this migration before the ` +
                `helper runs: detach its partitions, convert them, create the partitioned table again and ` +
                `attach them. Or pass the table in skipTables and convert it later. See "Partitioned tables" in ` +
                `https://docs.vendure.io/guides/developer-guide/migrating-from-v3/date-time-columns`,
        );
    }
}

async function convertColumns(
    queryRunner: QueryRunner,
    options: TimestamptzMigrationOptions,
    columns: ColumnWithMetadata[],
    to: 'with time zone' | 'without time zone',
) {
    await assertNoPartitionKeyColumns(queryRunner, columns, to);
    // Read the session settings before changing them: they are the default databaseTimezone, and
    // they are restored afterwards so that later migrations in the same transaction are unaffected.
    const [{ tz: previousTimezone, lockTimeout: previousLockTimeout }] = await queryRunner.query(
        `SELECT current_setting('TimeZone') AS tz, current_setting('lock_timeout') AS "lockTimeout"`,
    );
    const databaseTimezone = await resolveZone(queryRunner, options.databaseTimezone ?? previousTimezone);
    const processTimezone = await resolveZone(
        queryRunner,
        options.processTimezone ?? currentProcessTimezone(),
    );
    if (to === 'with time zone' && options.verify !== false) {
        await verifyTimezones(queryRunner, columns, processTimezone, databaseTimezone);
    }
    if (options.lockTimeout) {
        await queryRunner.query(`SELECT set_config('lock_timeout', $1, true)`, [options.lockTimeout]);
    }
    // With the session in UTC, Postgres 12+ converts timestamp <-> timestamptz without a rewrite
    // when no USING clause is given.
    await queryRunner.query(`SELECT set_config('timezone', 'UTC', true)`);
    try {
        for (const tableColumns of groupByTable(columns).values()) {
            const clauses = tableColumns.map(c => {
                const zone = c.filledByDatabase ? databaseTimezone : processTimezone;
                const type = `timestamp${c.precision != null ? `(${c.precision})` : ''} ${to}`;
                const col = quoteIdent(c.column);
                const using = isUtcTimezone(zone)
                    ? ''
                    : to === 'with time zone'
                      ? ` USING ${wallTimeToInstant(col, zone)}`
                      : ` USING ${col} AT TIME ZONE ${quoteLiteral(zone)}`;
                return `ALTER COLUMN ${col} TYPE ${type}${using}`;
            });
            const table = `${quoteIdent(tableColumns[0].schema)}.${quoteIdent(tableColumns[0].table)}`;
            await run(queryRunner, `ALTER TABLE ${table} ${clauses.join(', ')}`, options.log);
        }
    } finally {
        if (queryRunner.isTransactionActive) {
            await queryRunner
                .query(`SELECT set_config('timezone', $1, true), set_config('lock_timeout', $2, true)`, [
                    previousTimezone,
                    previousLockTimeout,
                ])
                .catch(() => {
                    // The transaction failed; it is rolled back, and the settings with it.
                });
        }
    }
}

/**
 * @description
 * Lists the columns which {@link migrateTimestampColumnsToTimestamptz} would convert, and estimates
 * the difference between the timezone of the Node.js process and the timezone of Postgres from your
 * orders. Changes nothing, and does not abort a surrounding transaction.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function previewTimestamptzMigration(
    queryRunner: QueryRunner,
): Promise<TimestamptzMigrationPreview> {
    const columns = await findColumns(queryRunner, 'timestamp without time zone');
    return previewConversion(queryRunner, columns.map(stripMetadata), orderAndPaymentTables(columns));
}

/**
 * Throws if the orders contradict the two zones. See `TimestamptzMigrationOptions.verify`.
 */
async function verifyTimezones(
    queryRunner: QueryRunner,
    columns: ColumnWithMetadata[],
    processTimezone: string,
    databaseTimezone: string,
) {
    const mismatches = findTimezoneMismatches(
        await measureOffsetByMonth(queryRunner, orderAndPaymentTables(columns)),
        processTimezone,
        databaseTimezone,
    ).map(
        m =>
            `${m.month}: the orders show ${m.hours}h, the timezones give ${m.expectedHours}h (${m.orders} orders)`,
    );
    if (mismatches.length) {
        throw new Error(
            `The existing dates do not look like they were written with processTimezone "${processTimezone}" ` +
                `and databaseTimezone "${databaseTimezone}". Converting would shift them. For each month, ` +
                `orderPlacedAt minus the first payment's createdAt should equal the offset of processTimezone ` +
                `minus the offset of databaseTimezone:\n  ${mismatches.join('\n  ')}\n` +
                `Pass the timezones the data was written in. If they changed over time, convert the ` +
                `affected rows by hand first, then pass verify: false. With synchronize: true, convert ` +
                `them with a migration instead.`,
        );
    }
}

function groupByTable(columns: ColumnWithMetadata[]) {
    const map = new Map<string, ColumnWithMetadata[]>();
    for (const c of columns) {
        const key = `${c.schema}.${c.table}`;
        map.set(key, [...(map.get(key) ?? []), c]);
    }
    return map;
}

async function run(queryRunner: QueryRunner, sql: string, log = true) {
    const start = Date.now();
    await queryRunner.query(sql);
    if (log) {
        console.log(`${sql} (${Date.now() - start} ms)`);
    }
}

export {
    type PartitionKeyColumn,
    previewTimestamptzMigrationFromSchema,
    type TimestampColumnToMigrate,
    type TimestamptzMigrationPreview,
    type TimezoneMismatch,
} from './v4_0_timestamptz_preview';
