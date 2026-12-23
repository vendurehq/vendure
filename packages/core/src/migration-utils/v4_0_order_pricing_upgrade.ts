import { DataSource, EntityMetadata, QueryRunner, TableColumn } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';

import { coreEntitiesMap } from '../entity/entities';

import { V4DataMigrationRefusal } from './v4_0_data_migration_refusal';
import { BackfillTables } from './v4_0_order_pricing_backfill_tables';
import {
    OrderPricingSnapshotColumn,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
} from './v4_0_order_pricing_snapshot_columns';
import {
    dropV39QuoteColumns,
    restoreV39QuoteColumns,
    withV39QuoteColumns,
} from './v4_0_order_pricing_v39_columns';

// The v4 upgrade of the order pricing (Linear OSS-1835): the generated migration adds the snapshot
// columns nullable, runs backfillOrderPricingSnapshot() in a migration of its own, then sets the
// NOT NULL constraints and the defaults with finishOrderPricingSnapshotColumns(). Startup refuses
// while an order has no snapshot.

/** The columns that the v4 entities declare NOT NULL: nullable until the backfill has filled them. */
const constrainedColumns = V4_ORDER_PRICING_SNAPSHOT_COLUMNS.filter(c => !c.nullable);

function metadataOf(t: BackfillTables, entity: OrderPricingSnapshotColumn['entity']): EntityMetadata {
    switch (entity) {
        case 'Order':
            return t.order;
        case 'OrderLine':
            return t.line;
        case 'ShippingLine':
            return t.shipping;
        case 'Surcharge':
            return t.surcharge;
        case 'CancellationLine':
            return t.cancellation;
    }
}

/** The constrained columns, as entity metadata, grouped by table. */
function constrainedColumnsByTable(t: BackfillTables): Map<EntityMetadata, ColumnMetadata[]> {
    const byTable = new Map<EntityMetadata, ColumnMetadata[]>();
    for (const c of constrainedColumns) {
        const metadata = metadataOf(t, c.entity);
        const column = metadata.findColumnWithPropertyName(c.name);
        if (!column) {
            throw new Error(`Could not find the ${c.entity}.${c.name} column`);
        }
        byTable.set(metadata, [...(byTable.get(metadata) ?? []), column]);
    }
    return byTable;
}

/**
 * Runs `fn` with the order pricing snapshot columns declared nullable and without a default, as
 * the v4 schema migration adds them to a v3 database, and with the 3.9 quote columns that the
 * backfill reads, when the database has them. The metadata is restored afterwards.
 *
 * @internal
 */
export async function withSnapshotColumnsNullable<T>(
    dataSource: DataSource,
    fn: () => Promise<T>,
): Promise<T> {
    const queryRunner = dataSource.createQueryRunner();
    const t = new BackfillTables(queryRunner);
    await queryRunner.release();
    const saved = [...constrainedColumnsByTable(t).values()]
        .flat()
        .map(column => ({ column, isNullable: column.isNullable, default: column.default }));
    for (const { column } of saved) {
        column.isNullable = true;
        column.default = undefined;
    }
    try {
        return await withV39QuoteColumns(dataSource, fn);
    } finally {
        for (const { column, isNullable, default: defaultValue } of saved) {
            column.isNullable = isNullable;
            column.default = defaultValue;
        }
    }
}

/**
 * Whether the database holds v3 orders: the `order` table exists, and has no `total` column,
 * which v4 added.
 *
 * @internal
 */
export async function hasV3OrderTable(queryRunner: QueryRunner): Promise<boolean> {
    const t = new BackfillTables(queryRunner);
    return (
        (await queryRunner.hasTable(t.order.tablePath)) &&
        !(await queryRunner.hasColumn(t.order.tablePath, t.columnName(t.order, 'total')))
    );
}

/** Whether any order has no stored `total`, which the backfill writes last. */
async function hasOrderWithoutSnapshot(queryRunner: QueryRunner, t: BackfillTables): Promise<boolean> {
    const rows = await queryRunner.query(
        `SELECT 1 AS ${t.esc('found')} FROM ${t.table(t.order)} WHERE ${t.col(t.order, 'total')} IS NULL LIMIT 1`,
    );
    return rows.length > 0;
}

/**
 * Refuses while a row of the orders has no v4 price, such as one that a v3 server added after the
 * backfill, or left without an order. The database would only say that a column has a NULL.
 */
async function assertNoRowWithoutPrices(queryRunner: QueryRunner, t: BackfillTables): Promise<void> {
    for (const [metadata, price] of [
        [t.line, 'linePrice'],
        [t.shipping, 'price'],
        [t.surcharge, 'price'],
    ] as const) {
        const rows: Array<{ id: unknown }> = await queryRunner.query(
            `SELECT ${t.col(metadata, 'id')} AS ${t.esc('id')} FROM ${t.table(metadata)}
             WHERE ${t.col(metadata, price)} IS NULL ORDER BY ${t.col(metadata, 'id')} LIMIT 6`,
        );
        if (rows.length) {
            const ids = rows.slice(0, 5).map(row => String(row.id));
            throw new Error(
                `Some rows of ${metadata.tablePath} have no v4 prices, so the columns cannot be made NOT NULL ` +
                    `(ids ${ids.join(', ')}${rows.length > 5 ? ' and others' : ''}). When they belong to no order, run ` +
                    `backfillOrderPricingSnapshot() again in a migration before this one: it fills them. A row ` +
                    `with an order was written by a v3 server after the backfill converted its order: restore ` +
                    `the backup, stop every v3 server and run the upgrade again.`,
            );
        }
    }
}

const BACKFILL_HELP =
    'Generate the v4 migration with `vendure migrate generate <name>` against this database and run ' +
    'it: it adds the order pricing columns, fills them with backfillOrderPricingSnapshot(), then ' +
    'sets their constraints with finishOrderPricingSnapshotColumns(). See the v4 "Order pricing" ' +
    'migration guide.';

/**
 * @description
 * Sets the NOT NULL constraints and the defaults of the order pricing snapshot columns, as the
 * v4 entities declare them. The v4 migration from 3.x adds these columns nullable, so that
 * {@link backfillOrderPricingSnapshot} can find the orders it hasn't converted yet; this runs in
 * the migration after it. It refuses while an order has no `total`, which means the backfill
 * hasn't finished. It then drops the `quotedLinePrice` and `quotedQuantity` columns of 3.9, which
 * only the backfill reads.
 *
 * Run it in a migration with a transaction (the default). On SQLite each table is rebuilt once,
 * and `order_line` a second time when it still has the 3.9 quote columns.
 *
 * @example
 * ```ts
 * import { finishOrderPricingSnapshotColumns, revertOrderPricingSnapshotColumns } from '\@vendure/core/upgrade';
 * import { MigrationInterface, QueryRunner } from 'typeorm';
 *
 * export class OrderPricingConstraints1700000000002 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await finishOrderPricingSnapshotColumns(queryRunner);
 *     }
 *
 *     public async down(queryRunner: QueryRunner): Promise<any> {
 *         await revertOrderPricingSnapshotColumns(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function finishOrderPricingSnapshotColumns(queryRunner: QueryRunner): Promise<void> {
    const t = new BackfillTables(queryRunner);
    if (await hasOrderWithoutSnapshot(queryRunner, t)) {
        throw new Error(
            'Some orders have no order pricing snapshot yet, so its columns cannot be made NOT NULL. ' +
                'Run backfillOrderPricingSnapshot() first, in a migration before this one.',
        );
    }
    await assertNoRowWithoutPrices(queryRunner, t);
    await changeColumns(queryRunner, t, column => column);
    await dropV39QuoteColumns(queryRunner);
}

/**
 * @description
 * The options of {@link revertOrderPricingSnapshotColumns}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface RevertOrderPricingSnapshotColumnsOptions {
    /**
     * @description
     * Adds back the `quotedLinePrice` and `quotedQuantity` columns of 3.9, which
     * {@link finishOrderPricingSnapshotColumns} dropped. They come back empty. The migration that
     * `vendure migrate generate` writes sets it when the database had them.
     *
     * @default false
     */
    restoreQuoteColumns?: boolean;
}

/**
 * @description
 * Undoes {@link finishOrderPricingSnapshotColumns}: the order pricing snapshot columns become
 * nullable again, without a default. Their values stay.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function revertOrderPricingSnapshotColumns(
    queryRunner: QueryRunner,
    options: RevertOrderPricingSnapshotColumnsOptions = {},
): Promise<void> {
    if (options.restoreQuoteColumns) {
        await restoreV39QuoteColumns(queryRunner);
    }
    const t = new BackfillTables(queryRunner);
    await changeColumns(queryRunner, t, column => {
        column.isNullable = true;
        column.default = undefined;
        return column;
    });
}

/** Changes the constrained columns of each table at once, to `target` of the entity's column. */
async function changeColumns(
    queryRunner: QueryRunner,
    t: BackfillTables,
    target: (column: TableColumn) => TableColumn,
) {
    const driver = queryRunner.connection.driver;
    for (const [metadata, columns] of constrainedColumnsByTable(t)) {
        const table = await queryRunner.getTable(metadata.tablePath);
        if (!table) {
            throw new Error(`Could not find the ${metadata.tablePath} table`);
        }
        const changes = columns.map(column => {
            const oldColumn = table.findColumnByName(column.databaseName);
            if (!oldColumn) {
                throw new Error(
                    `The ${metadata.tablePath}.${column.databaseName} column is missing. ${BACKFILL_HELP}`,
                );
            }
            const newColumn = target(new TableColumn(TableUtils.createTableColumnOptions(column, driver)));
            return { oldColumn, newColumn };
        });
        await queryRunner.changeColumns(table, changes);
    }
}

/**
 * Refuses to start on a v3 database, or while an order has no order pricing snapshot. Once the
 * v4 migration has run, the `total` column is NOT NULL and only its definition is read. While it
 * is still nullable, the check looks for one order without a `total` (a scan of the orders table
 * when there is none), and warns when it finds none: the migration that sets the constraints
 * hasn't run.
 *
 * @internal
 */
export async function assertOrderPricingSnapshotComplete(
    queryRunner: QueryRunner,
    options: { warn: (message: string) => void },
): Promise<void> {
    const t = new BackfillTables(queryRunner);
    const table = await queryRunner.getTable(t.order.tablePath);
    const total = table?.findColumnByName(t.columnName(t.order, 'total'));
    if (!table) {
        // An empty database, which synchronize or the first migration creates
        return;
    }
    if (!total) {
        throw new V4DataMigrationRefusal(
            `This database has orders from Vendure 3, without the order pricing columns. ${BACKFILL_HELP}`,
        );
    }
    if (!total.isNullable) {
        return;
    }
    if (await hasOrderWithoutSnapshot(queryRunner, t)) {
        throw new V4DataMigrationRefusal(
            `Some orders have no order pricing snapshot (no stored total). ${BACKFILL_HELP}`,
        );
    }
    if (!metadataNullable(t)) {
        options.warn(
            'The order pricing snapshot columns are still nullable. Run the migration that calls ' +
                'finishOrderPricingSnapshotColumns().',
        );
    }
}

/**
 * Whether the entity metadata itself declares `total` nullable. The backfill e2e tests do, with an
 * EntityMetadataModifier, to store orders without a snapshot; the warning would only be noise.
 */
function metadataNullable(t: BackfillTables): boolean {
    return !!t.order.findColumnWithPropertyName('total')?.isNullable;
}

/**
 * With `synchronize`, refuses to start on a database with v3 orders. Synchronizing would add the
 * order pricing snapshot columns NOT NULL with their defaults, so every order would get totals of
 * 0, and the startup check could no longer tell them from converted orders. A database with an
 * empty orders table is synchronized as usual.
 *
 * @internal
 */
export async function assertNoV3OrdersToSynchronize(queryRunner: QueryRunner): Promise<void> {
    // A DataSource with only some of the entities, as some tests make, has no orders to check
    if (!queryRunner.connection.hasMetadata(coreEntitiesMap.Order) || !(await hasV3OrderTable(queryRunner))) {
        return;
    }
    const t = new BackfillTables(queryRunner);
    const rows = await queryRunner.query(`SELECT 1 AS ${t.esc('found')} FROM ${t.table(t.order)} LIMIT 1`);
    if (rows.length) {
        throw new Error(
            'This database has orders from Vendure 3, which have no order pricing snapshot. ' +
                'Synchronizing would set their totals to 0. Set synchronize to false and run the v4 ' +
                `migration instead. ${BACKFILL_HELP}`,
        );
    }
}
