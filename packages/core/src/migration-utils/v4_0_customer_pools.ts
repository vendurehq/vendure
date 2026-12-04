import { DataSource, EntityMetadata, QueryRunner, TableColumn } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';

import { CustomerPool } from '../entity/customer-pool/customer-pool.entity';
import { getPoolScopedEntities } from '../entity/pool/pool-scoped-registry';
import { DEFAULT_CUSTOMER_POOL_CODE } from '../service/helpers/store-mirror/store-mirror';

// The v4 upgrade of the customer accounts: v4 puts every Customer and CustomerGroup (and any other
// pool-scoped entity) on a CustomerPool, with a NOT NULL poolId. The generated migration adds the
// poolId columns nullable, migrateCustomersToPools() fills them and then sets NOT NULL. Startup
// refuses while a row has no pool.

const MIGRATION_HELP =
    'Generate the v4 migration with `vendure migrate generate <name>` against this database, call ' +
    'migrateCustomersToPools() in it after migrateChannelsToStores(), and run it. See the v4 ' +
    '"Database migration" guide.';

/**
 * @description
 * The result of {@link migrateCustomersToPools}.
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @since 4.0.0
 */
export interface CustomerPoolsMigrationResult {
    /**
     * The rows which had no pool and were put on the default pool, by table name.
     */
    assignedToDefaultPool: Record<string, number>;
}

/** The poolId column of each pool-scoped entity of the DataSource. */
function poolColumns(dataSource: DataSource): Array<{ metadata: EntityMetadata; column: ColumnMetadata }> {
    const result: Array<{ metadata: EntityMetadata; column: ColumnMetadata }> = [];
    for (const target of getPoolScopedEntities()) {
        if (!dataSource.hasMetadata(target)) {
            continue;
        }
        const metadata = dataSource.getMetadata(target);
        const column = metadata.findColumnWithPropertyName('poolId');
        if (column) {
            result.push({ metadata, column });
        }
    }
    return result;
}

/**
 * The poolId columns of the pool-scoped tables which exist without one: the tables of a database
 * from before v4.
 */
async function poolColumnsMissing(queryRunner: QueryRunner): Promise<ColumnMetadata[]> {
    const missing: ColumnMetadata[] = [];
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        if (
            (await queryRunner.hasTable(metadata.tablePath)) &&
            !(await queryRunner.hasColumn(metadata.tablePath, column.databaseName))
        ) {
            missing.push(column);
        }
    }
    return missing;
}

/**
 * Runs `fn` with the poolId columns which the database lacks declared nullable, as the v4 schema
 * migration adds them to a v3 database. Columns which exist keep their definition, so a NOT NULL
 * column is never relaxed. The metadata is restored afterwards.
 *
 * @internal
 */
export async function withMissingPoolColumnsNullable<T>(
    dataSource: DataSource,
    fn: (columnsAdded: number) => Promise<T>,
): Promise<T> {
    const queryRunner = dataSource.createQueryRunner();
    let columns: ColumnMetadata[];
    try {
        columns = await poolColumnsMissing(queryRunner);
    } finally {
        await queryRunner.release();
    }
    const saved = columns.map(column => column.isNullable);
    for (const column of columns) {
        column.isNullable = true;
    }
    try {
        return await fn(columns.length);
    } finally {
        columns.forEach((column, i) => (column.isNullable = saved[i]));
    }
}

/**
 * @description
 * v4.0 data migration for CustomerPools. In v4 every Customer and CustomerGroup belongs to one
 * CustomerPool, and an email address identifies one Customer per pool. The v4 migration of a 3.x
 * database adds their `poolId` columns nullable. This helper puts every row without a pool on the
 * default pool, which every Store of a migrated database is on, and then makes the columns
 * NOT NULL, as the v4 entities declare them. So all Customers stay one customer base, as in v3.
 *
 * Call it after {@link migrateChannelsToStores}, which creates the default pool. It creates the
 * pool itself if needed. It can be run again: it only fills rows without a pool, and leaves
 * columns which are already NOT NULL alone. On SQLite each table is rebuilt once.
 *
 * @example
 * ```ts
 * await migrateChannelsToStores(queryRunner);
 * await migrateCustomersToPools(queryRunner);
 * ```
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @docsWeight 0
 * @since 4.0.0
 */
export async function migrateCustomersToPools(
    queryRunner: QueryRunner,
): Promise<CustomerPoolsMigrationResult> {
    const dataSource = queryRunner.connection;
    const esc = (name: string) => dataSource.driver.escape(name);
    const result: CustomerPoolsMigrationResult = { assignedToDefaultPool: {} };
    let defaultPoolId: CustomerPool['id'] | undefined;
    for (const { metadata, column } of poolColumns(dataSource)) {
        const table = await queryRunner.getTable(metadata.tablePath);
        const oldColumn = table?.findColumnByName(column.databaseName);
        if (!table || !oldColumn) {
            throw new Error(
                `The ${metadata.tablePath}.${column.databaseName} column is missing. ${MIGRATION_HELP}`,
            );
        }
        const tableName = esc(metadata.tablePath);
        const poolId = esc(column.databaseName);
        const [{ count }] = await queryRunner.query(
            `SELECT COUNT(*) AS ${esc('count')} FROM ${tableName} WHERE ${poolId} IS NULL`,
        );
        if (Number(count) > 0) {
            defaultPoolId ??= await getOrCreateDefaultPoolId(queryRunner);
            const parameter = dataSource.driver.createParameter('poolId', 0);
            await queryRunner.query(
                `UPDATE ${tableName} SET ${poolId} = ${parameter} WHERE ${poolId} IS NULL`,
                [defaultPoolId],
            );
        }
        result.assignedToDefaultPool[metadata.tableName] = Number(count);
        if (oldColumn.isNullable && !column.isNullable) {
            const newColumn = new TableColumn(TableUtils.createTableColumnOptions(column, dataSource.driver));
            await queryRunner.changeColumn(table, oldColumn, newColumn);
        }
    }
    return result;
}

async function getOrCreateDefaultPoolId(queryRunner: QueryRunner): Promise<CustomerPool['id']> {
    const repository = queryRunner.manager.getRepository(CustomerPool);
    const existing = await repository.findOne({ where: { code: DEFAULT_CUSTOMER_POOL_CODE } });
    return (existing ?? (await repository.save(new CustomerPool({ code: DEFAULT_CUSTOMER_POOL_CODE })))).id;
}

/**
 * Refuses to start while a pool-scoped row has no pool, or a table lacks the `poolId` column. Once
 * {@link migrateCustomersToPools} has run, the columns are NOT NULL and only their definitions are
 * read.
 *
 * @internal
 */
export async function assertCustomerPoolsMigrated(queryRunner: QueryRunner): Promise<void> {
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        const table = await queryRunner.getTable(metadata.tablePath);
        if (!table) {
            // An empty database, which synchronize or the first migration creates
            continue;
        }
        const poolColumn = table.findColumnByName(column.databaseName);
        if (!poolColumn) {
            throw new Error(
                `The ${metadata.tablePath} table has no ${column.databaseName} column. ${MIGRATION_HELP}`,
            );
        }
        if (!poolColumn.isNullable) {
            continue;
        }
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        const rows = await queryRunner.query(
            `SELECT 1 AS ${esc('found')} FROM ${esc(metadata.tablePath)} WHERE ${esc(column.databaseName)} IS NULL LIMIT 1`,
        );
        if (rows.length) {
            throw new Error(`Some rows of ${metadata.tablePath} have no CustomerPool. ${MIGRATION_HELP}`);
        }
    }
}

/**
 * With `synchronize`, refuses to start on a database whose Customers or CustomerGroups have no
 * `poolId` column yet. Synchronizing would add it NOT NULL, which fails on existing rows.
 *
 * @internal
 */
export async function assertNoCustomersWithoutPoolToSynchronize(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        if (
            !(await queryRunner.hasTable(metadata.tablePath)) ||
            (await queryRunner.hasColumn(metadata.tablePath, column.databaseName))
        ) {
            continue;
        }
        const rows = await queryRunner.query(
            `SELECT 1 AS ${esc('found')} FROM ${esc(metadata.tablePath)} LIMIT 1`,
        );
        if (rows.length) {
            throw new Error(
                `The ${metadata.tablePath} table has rows from before v4, without a CustomerPool. ` +
                    `Set synchronize to false and run the v4 migration instead. ${MIGRATION_HELP}`,
            );
        }
    }
}
