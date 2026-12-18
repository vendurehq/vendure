import type {
    Driver,
    ObjectLiteral,
    QueryResult,
    QueryRunner,
    TableColumn,
    TableColumnOptions,
} from 'typeorm';

import { isPostgresDatabase } from '../connection/timezone-utils';

// SQL helpers shared by the migration helpers.

/**
 * @description
 * The `type` of a seller Order, as stored in the `order` table.
 *
 * @internal
 */
export const SELLER_ORDER_TYPE = 'Seller';

/**
 * @description
 * The name of a table with the `entityPrefix` of the connection options applied, and on
 * Postgres the `schema` option, as `schema.table`. TypeORM's QueryRunner methods accept that
 * form; raw SQL must escape it with {@link escTable}.
 *
 * @internal
 */
export function qualifiedTableName(queryRunner: Pick<QueryRunner, 'connection'>, table: string): string {
    const options = queryRunner.connection.options;
    const prefixed = `${options.entityPrefix ?? ''}${table}`;
    const { schema } = options as { schema?: string };
    return (isPostgresDatabase(options.type) || options.type === 'cockroachdb') && schema
        ? `${schema}.${prefixed}`
        : prefixed;
}

/**
 * Escapes a table name from {@link qualifiedTableName} for raw SQL, the schema and the table
 * separately.
 *
 * @internal
 */
export function escTable(queryRunner: Pick<QueryRunner, 'connection'>, qualifiedName: string): string {
    return qualifiedName
        .split('.')
        .map(part => queryRunner.connection.driver.escape(part))
        .join('.');
}

/**
 * The driver's `escapeQueryWithParameters()`, which replaces the named parameters (`:name`,
 * `:...names`) of a query with those of the driver. TypeORM 0.3 requires a third argument, the
 * native parameters, which TypeORM 1 no longer has. The upgrade previews of the CLI run on the
 * TypeORM 0.3 of a v3 project.
 *
 * @internal
 */
export function escapeQueryWithParameters(
    driver: Driver,
    sql: string,
    parameters: ObjectLiteral,
): [string, any[]] {
    const v03Driver = driver as unknown as {
        escapeQueryWithParameters(
            sql: string,
            parameters: ObjectLiteral,
            nativeParameters: ObjectLiteral,
        ): [string, any[]];
    };
    return v03Driver.escapeQueryWithParameters(sql, parameters, {});
}

/**
 * Raw SQL against the tables of the connection, with the `entityPrefix` and, on Postgres, the
 * `schema` of its options.
 *
 * @internal
 */
export class MigrationSql {
    constructor(readonly queryRunner: QueryRunner) {}

    esc = (name: string) => this.queryRunner.connection.driver.escape(name);

    tbl = (name: string) => escTable(this.queryRunner, this.qualified(name));

    qualified = (name: string) => qualifiedTableName(this.queryRunner, name);

    hasTable(name: string): Promise<boolean> {
        return this.queryRunner.hasTable(this.qualified(name));
    }

    async tableColumns(name: string): Promise<TableColumn[]> {
        return (await this.queryRunner.getTable(this.qualified(name)))?.columns ?? [];
    }

    async columns(name: string): Promise<string[]> {
        return ((await this.queryRunner.getTable(this.qualified(name)))?.columns ?? []).map(c => c.name);
    }

    /** Runs a statement with named parameters (`:name`, `:...names`) and returns the rows it changed. */
    async run(sql: string, parameters: ObjectLiteral = {}): Promise<number> {
        const result: QueryResult = await this.queryRunner.query(...this.escape(sql, parameters), true);
        return result.affected ?? 0;
    }

    rows<T>(sql: string, parameters: ObjectLiteral = {}): Promise<T[]> {
        return this.queryRunner.query(...this.escape(sql, parameters));
    }

    private escape(sql: string, parameters: ObjectLiteral): [string, any[]] {
        return escapeQueryWithParameters(this.queryRunner.connection.driver, sql, parameters);
    }

    async exists(sql: string, parameters: ObjectLiteral = {}): Promise<boolean> {
        return (await this.rows(sql, parameters)).length > 0;
    }
}

/**
 * Builds `TableColumnOptions` for a scratch/record table column whose type matches an existing
 * id column (preserving `length`, e.g. `varchar(36)` on MySQL UUID schemas).
 *
 * @internal
 */
export function idColumnOptions(
    name: string,
    source: TableColumn | undefined,
    extra: Partial<TableColumnOptions> = {},
): TableColumnOptions {
    const type = source?.type ?? 'integer';
    const length = source?.length ? source.length : undefined;
    return {
        name,
        type,
        ...(length ? { length } : {}),
        ...extra,
    };
}

/**
 * When the table's id column is neither auto-incremented nor covered by a database-side
 * default (the case for the uuid EntityIdStrategy on MySQL and SQLite, where TypeORM
 * generates uuids in the application layer), the INSERT ... SELECT must supply the id
 * itself.
 *
 * @internal
 */
export async function getExplicitIdClauses(
    queryRunner: QueryRunner,
    tableName: string,
): Promise<{ columns: string; select: string }> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const table = await queryRunner.getTable(tableName);
    const idColumn = table?.findColumnByName('id');
    if (!idColumn) {
        throw new Error(`Could not inspect the id column of the ${tableName} table.`);
    }
    const isAutoIncrement = idColumn.isGenerated && idColumn.generationStrategy === 'increment';
    const hasDatabaseDefault = idColumn.default !== undefined && idColumn.default !== null;
    if (isAutoIncrement || hasDatabaseDefault) {
        return { columns: '', select: '' };
    }
    return { columns: `${esc('id')}, `, select: `${getUuidExpression(queryRunner, tableName)}, ` };
}

function getUuidExpression(queryRunner: QueryRunner, tableName: string): string {
    // `sqlite` was removed from the driver type union in TypeORM v1, but 0.3 still reports it.
    const type: string = queryRunner.connection.options.type;
    switch (type) {
        case 'mysql':
        case 'mariadb':
        case 'aurora-mysql':
            return 'UUID()';
        case 'postgres':
        case 'aurora-postgres':
        case 'cockroachdb':
            return 'gen_random_uuid()';
        case 'sqlite':
        case 'better-sqlite3':
        case 'sqljs':
            // uuid v4 recipe: randomblob() is non-deterministic, so it is evaluated per row
            return (
                "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || " +
                "substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || " +
                "substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))"
            );
        default:
            throw new Error(
                `The v4 migration helpers cannot generate uuid primary keys for the "${type}" driver. ` +
                    `Populate the ${tableName} table manually in your migration.`,
            );
    }
}

/**
 * Runs `fn` with the foreign keys of a SQLite database off, if they are on, and turns them on
 * again afterwards. SQLite changes a column by rebuilding its table, and drops the old table:
 * with the foreign keys on, that deletes the rows of the tables which refer to it with
 * `ON DELETE CASCADE`, or fails. A migration which TypeORM runs has them off already. Other
 * databases run `fn` as it is.
 *
 * @internal
 */
export async function withSqliteForeignKeysOff<T>(
    queryRunner: QueryRunner,
    fn: () => Promise<T>,
): Promise<T> {
    const type: string = queryRunner.connection.options.type;
    if (!['sqlite', 'better-sqlite3', 'sqljs'].includes(type)) {
        return fn();
    }
    const [{ foreign_keys: enabled }] = await queryRunner.query('PRAGMA foreign_keys');
    if (!Number(enabled)) {
        return fn();
    }
    await queryRunner.query('PRAGMA foreign_keys = OFF');
    const [{ foreign_keys: stillEnabled }] = await queryRunner.query('PRAGMA foreign_keys');
    if (Number(stillEnabled)) {
        // SQLite ignores the PRAGMA inside a transaction, and rebuilding the table with foreign
        // keys on would delete or fail on the rows which refer to it
        throw new Error(
            'Could not turn off the foreign keys of SQLite, which is not possible inside a transaction. ' +
                'Run the migration with transaction: "none", or call this helper outside a transaction.',
        );
    }
    try {
        return await fn();
    } finally {
        await queryRunner.query('PRAGMA foreign_keys = ON');
    }
}
