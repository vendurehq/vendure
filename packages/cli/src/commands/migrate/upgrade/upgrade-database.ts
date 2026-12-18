import type { DataSource, DataSourceOptions, QueryRunner, TableColumn } from 'typeorm';

/**
 * The database types that `vendure migrate upgrade` supports, as a short name. `sqlite` stands for
 * the TypeORM drivers `better-sqlite3`, `sqlite` and `sqljs`.
 */
export type UpgradeDatabaseType = 'postgres' | 'mysql' | 'mariadb' | 'sqlite';

/** Which database the upgrade reads, without credentials. */
export interface DatabaseIdentity {
    type: string;
    host?: string;
    port?: number;
    database?: string;
    schema?: string;
}

/**
 * What the phase detection and the preflight read from the database. It reads the tables by
 * their v3 or v4 names, with the `entityPrefix` and, on Postgres, the `schema` of the connection,
 * and never needs entity metadata, so it works on a v3 project whose `@vendure/core` is 3.x.
 */
export interface SchemaReader {
    type: UpgradeDatabaseType;
    hasTable(table: string): Promise<boolean>;
    /** The column, or `undefined` when its table or the column does not exist. */
    column(table: string, column: string): Promise<{ type: string; nullable: boolean } | undefined>;
    /** Whether a row of the table has `NULL` in the column. */
    hasNull(table: string, column: string): Promise<boolean>;
    /** The tables of the database (or the Postgres schema), without the `entityPrefix`. */
    tables(): Promise<string[]>;
    /** The names of the migrations the migrations table records as applied, oldest first. */
    executedMigrations(): Promise<string[]>;
}

/**
 * The connection options of a `--db-url`. A Postgres, MySQL or MariaDB URL is passed to TypeORM
 * as its `url`. `sqlite:<file>` (or `file:<file>`) opens the file with `better-sqlite3`.
 */
export function connectionOptionsFromUrl(dbUrl: string): DataSourceOptions {
    const sqlite = /^(sqlite|file):(\/\/)?(.+)$/.exec(dbUrl);
    if (sqlite) {
        return { type: 'better-sqlite3', database: sqlite[3] };
    }
    let url: URL;
    try {
        url = new URL(dbUrl);
    } catch {
        throw new Error('it is not a URL. Use postgres://, mysql://, mariadb:// or sqlite:<file>');
    }
    const protocol = url.protocol.replace(/:$/, '');
    const type = (
        { postgres: 'postgres', postgresql: 'postgres', mysql: 'mysql', mariadb: 'mariadb' } as const
    )[protocol as 'postgres'];
    if (!type) {
        throw new Error(
            `the protocol "${protocol}" is not supported. Use postgres://, mysql://, mariadb:// or sqlite:<file>`,
        );
    }
    if (url.pathname.replace(/^\//, '') === '') {
        throw new Error('it names no database');
    }
    // A Postgres schema can be given as ?schema=name, as many tools do
    const schema = type === 'postgres' ? url.searchParams.get('schema') : null;
    return { type, url: dbUrl, ...(schema ? { schema } : {}) };
}

/** The short name of a TypeORM database type, or `undefined` for one the upgrade does not support. */
export function upgradeDatabaseType(type: string): UpgradeDatabaseType | undefined {
    switch (type) {
        case 'postgres':
        case 'mysql':
        case 'mariadb':
            return type;
        case 'better-sqlite3':
        case 'sqlite':
        case 'sqljs':
            return 'sqlite';
    }
}

/** Which database the options point at, without the user name or password. */
export function databaseIdentity(options: DataSourceOptions): DatabaseIdentity {
    const o = options as unknown as Record<string, unknown>;
    const identity: DatabaseIdentity = { type: String(o.type) };
    const url = typeof o.url === 'string' ? URL.parse(o.url) : null;
    if (url) {
        identity.host = url.hostname;
        if (url.port) {
            identity.port = Number(url.port);
        }
        identity.database = safeDecode(url.pathname.replace(/^\//, ''));
    } else if (typeof o.url !== 'string') {
        if (typeof o.host === 'string') {
            identity.host = o.host;
        }
        if (typeof o.port === 'number') {
            identity.port = o.port;
        }
        if (typeof o.database === 'string') {
            identity.database = o.database;
        }
    }
    if (typeof o.schema === 'string') {
        identity.schema = o.schema;
    }
    return identity;
}

/**
 * The options that open an SQLite file read-only, and make a missing file an error instead of a
 * new, empty database: `readonly` and `fileMustExist` for `better-sqlite3`, and the `OPEN_READONLY`
 * flag (without `OPEN_CREATE`) for the `sqlite3` driver.
 */
export function readOnlyFileOptions(options: DataSourceOptions): Record<string, unknown> {
    switch (options.type as string) {
        case 'better-sqlite3':
            return { readonly: true, fileMustExist: true };
        case 'sqlite':
            return { flags: SQLITE_OPEN_READONLY };
        default:
            return {};
    }
}

/** `sqlite3.OPEN_READONLY` */
const SQLITE_OPEN_READONLY = 0x00000001;

function safeDecode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** An open, read-only connection for the upgrade commands. */
export interface UpgradeConnection {
    reader: SchemaReader;
    /** The migration classes the config's `migrations` patterns load, or why they could not load. */
    migrations: { names: string[] } | { error: string } | undefined;
    close(): Promise<void>;
}

/**
 * Opens the database read-only. SQLite is opened with `readonly` and `fileMustExist`, so a wrong
 * path is an error and not a new empty database. On Postgres, MySQL and MariaDB every query runs
 * in one read-only transaction, which is rolled back on close.
 *
 * `withMigrations` loads the classes of the config's `migrations` patterns, so that the preflight
 * can name the migrations that have not run. When they fail to load, the connection opens without
 * them and `migrations` holds the error.
 */
export async function openUpgradeConnection(
    typeorm: Pick<typeof import('typeorm'), 'DataSource'>,
    options: DataSourceOptions,
    withMigrations: boolean,
): Promise<UpgradeConnection> {
    const type = upgradeDatabaseType(options.type);
    if (!type) {
        throw new Error(`The database type "${options.type}" is not supported by the upgrade`);
    }
    const base = {
        ...options,
        entities: [],
        subscribers: [],
        synchronize: false,
        migrationsRun: false,
        dropSchema: false,
        logging: false,
        ...readOnlyFileOptions(options),
        // sql.js keeps the database in memory and only writes it back with autoSave
        ...(options.type === 'sqljs' ? { autoSave: false } : {}),
    } as DataSourceOptions;
    let migrations: UpgradeConnection['migrations'];
    let dataSource: DataSource | undefined;
    if (withMigrations && options.migrations) {
        try {
            dataSource = await new typeorm.DataSource(base).initialize();
            migrations = { names: dataSource.migrations.map(m => m.name ?? m.constructor.name) };
        } catch (e) {
            // A connection that fails again without the migrations is a database problem, which
            // the second attempt reports
            migrations = { error: e instanceof Error ? e.message : String(e) };
            dataSource = undefined;
        }
    }
    if (!dataSource) {
        dataSource = await new typeorm.DataSource({
            ...base,
            migrations: [],
        }).initialize();
    }
    const queryRunner = dataSource.createQueryRunner();
    let inTransaction = false;
    try {
        if (type !== 'sqlite') {
            await queryRunner.query('START TRANSACTION READ ONLY');
            inTransaction = true;
        }
    } catch (e) {
        await queryRunner.release();
        await dataSource.destroy();
        throw e;
    }
    const ds = dataSource;
    return {
        reader: new QueryRunnerSchemaReader(queryRunner, type),
        migrations,
        async close() {
            try {
                if (inTransaction) {
                    await queryRunner.query('ROLLBACK');
                }
            } finally {
                await queryRunner.release();
                await ds.destroy();
            }
        },
    };
}

/** A {@link SchemaReader} over a TypeORM query runner. */
export class QueryRunnerSchemaReader implements SchemaReader {
    constructor(
        private readonly queryRunner: QueryRunner,
        readonly type: UpgradeDatabaseType,
    ) {}

    private get options() {
        return this.queryRunner.connection.options as DataSourceOptions & { schema?: string };
    }

    private get prefix(): string {
        return this.options.entityPrefix ?? '';
    }

    /** The table name with the prefix, and on Postgres the schema, as the query runner takes it. */
    qualified(table: string): string {
        const prefixed = `${this.prefix}${table}`;
        return this.type === 'postgres' && this.options.schema
            ? `${this.options.schema}.${prefixed}`
            : prefixed;
    }

    private escTable(table: string): string {
        return this.qualified(table)
            .split('.')
            .map(part => this.queryRunner.connection.driver.escape(part))
            .join('.');
    }

    hasTable(table: string): Promise<boolean> {
        return this.queryRunner.hasTable(this.qualified(table));
    }

    async column(table: string, column: string) {
        const found: TableColumn | undefined = (
            await this.queryRunner.getTable(this.qualified(table))
        )?.findColumnByName(column);
        return found ? { type: found.type, nullable: found.isNullable } : undefined;
    }

    async hasNull(table: string, column: string): Promise<boolean> {
        const esc = (name: string) => this.queryRunner.connection.driver.escape(name);
        const rows: unknown[] = await this.queryRunner.query(
            `SELECT 1 FROM ${this.escTable(table)} WHERE ${esc(column)} IS NULL LIMIT 1`,
        );
        return rows.length > 0;
    }

    async tables(): Promise<string[]> {
        let rows: Array<{ name: string }>;
        if (this.type === 'postgres') {
            rows = await this.queryRunner.query(
                `SELECT table_name AS name FROM information_schema.tables
                 WHERE table_schema = COALESCE($1::text, current_schema()) AND table_type = 'BASE TABLE'`,
                [this.options.schema ?? null],
            );
        } else if (this.type === 'sqlite') {
            rows = await this.queryRunner.query(
                `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
            );
        } else {
            // The tables of the current database only: information_schema lists every database
            rows = await this.queryRunner.query(
                `SELECT table_name AS name FROM information_schema.tables
                 WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`,
            );
        }
        const prefix = this.prefix;
        return rows
            .map(row => String(row.name ?? (row as Record<string, unknown>).NAME))
            .filter(name => name.startsWith(prefix))
            .map(name => name.slice(prefix.length))
            .sort((a, b) => a.localeCompare(b));
    }

    async executedMigrations(): Promise<string[]> {
        const { driver } = this.queryRunner.connection;
        const table = driver.buildTableName(
            this.options.migrationsTableName ?? 'migrations',
            this.options.schema,
            driver.database,
        );
        if (!(await this.queryRunner.hasTable(table))) {
            return [];
        }
        const esc = (name: string) => driver.escape(name);
        const escTable = table
            .split('.')
            .map(part => esc(part))
            .join('.');
        const rows: Array<{ name: string }> = await this.queryRunner.query(
            `SELECT ${esc('name')} AS ${esc('name')} FROM ${escTable} ORDER BY ${esc('id')} ASC`,
        );
        return rows.map(row => row.name);
    }
}
