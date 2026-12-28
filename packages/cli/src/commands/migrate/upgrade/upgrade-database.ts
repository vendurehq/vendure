import type { DataSourceOptions, QueryRunner, TableColumn } from 'typeorm';

import {
    openReadOnlyConnection,
    ReadOnlyConnection,
} from '../../../shared/upgrade-previews/read-only-connection.js';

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

function safeDecode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** An open, read-only connection for the upgrade commands, with a {@link SchemaReader} over it. */
export interface UpgradeConnection extends ReadOnlyConnection {
    reader: SchemaReader;
}

/**
 * Opens the database read-only, with the project's TypeORM (see {@link openReadOnlyConnection}):
 * SQLite is opened read-only and a missing file is an error, not a new empty database, and every
 * query runs in one read-only transaction, which is rolled back on close. `cwd` is a folder of the
 * project, from which the project's TypeORM is loaded and a relative SQLite file is resolved.
 *
 * `withMigrations` loads the classes of the config's `migrations` patterns, so that the preflight
 * can name the migrations that have not run.
 */
export async function openUpgradeConnection(
    options: DataSourceOptions,
    cwd: string,
    withMigrations: boolean,
): Promise<UpgradeConnection> {
    const type = upgradeDatabaseType(options.type);
    if (!type) {
        throw new Error(`The database type "${options.type}" is not supported by the upgrade`);
    }
    const connection = await openReadOnlyConnection(options as unknown as Record<string, unknown>, cwd, {
        withMigrations,
    });
    return { ...connection, reader: new QueryRunnerSchemaReader(connection.queryRunner, type) };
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
