import type { DataSource, DataSourceOptions } from 'typeorm';

/**
 * @description
 * The name of the TypeORM driver a Vendure project is configured with.
 *
 * This is TypeORM's own driver union widened with `sqlite`, which some TypeORM versions
 * declare and others do not, even though a project may be configured with it either way.
 * Switching on a driver name should use this type rather than `DataSourceOptions['type']`,
 * so that the `sqlite` branches stay reachable.
 *
 * @docsCategory data-access
 * @since 3.8.0
 */
export type VendureDatabaseType = DataSourceOptions['type'] | 'sqlite';

/**
 * @description
 * Returns the name of the TypeORM driver in use, widened to {@link VendureDatabaseType}.
 *
 * @docsCategory data-access
 * @since 3.8.0
 */
export function getDatabaseType(source: DataSource | DataSourceOptions): VendureDatabaseType {
    // Discriminated on `type` rather than `options`, because the mssql driver options carry
    // an `options` property of their own. Checked structurally rather than with `instanceof`,
    // so that a DataSource created by a second copy of TypeORM is still recognised.
    const options = 'type' in source ? source : source.options;
    return options.type;
}

type DriverName = VendureDatabaseType | string | undefined;

/**
 * @description
 * Whether the driver talks to Postgres, including Aurora Postgres. CockroachDB is not included,
 * as it differs from Postgres in more than its SQL syntax; see {@link isPostgresDialect}.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export function isPostgresDatabase(type: DriverName): boolean {
    return type === 'postgres' || type === 'aurora-postgres';
}

/**
 * @description
 * Whether the driver talks to MySQL or MariaDB, including Aurora MySQL.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export function isMysqlDatabase(type: DriverName): boolean {
    return type === 'mysql' || type === 'mariadb' || type === 'aurora-mysql';
}

/**
 * @description
 * Whether the driver is `sqlite`, `better-sqlite3` or `sqljs`, the SQLite drivers which Vendure
 * runs on.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export function isSqliteDatabase(type: DriverName): boolean {
    return type === 'sqlite' || type === 'better-sqlite3' || type === 'sqljs';
}

/**
 * @description
 * Whether the driver takes the Postgres dialect of SQL: {@link isPostgresDatabase} and
 * CockroachDB. Use it only to choose SQL syntax, not to decide behaviour that depends on the
 * database engine.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export function isPostgresDialect(type: DriverName): boolean {
    return isPostgresDatabase(type) || type === 'cockroachdb';
}

/**
 * @description
 * Whether the driver takes the SQLite dialect of SQL: every TypeORM SQLite driver. Use it only
 * to choose SQL syntax.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export function isSqliteDialect(type: DriverName): boolean {
    return (
        isSqliteDatabase(type) ||
        type === 'capacitor' ||
        type === 'cordova' ||
        type === 'expo' ||
        type === 'nativescript' ||
        type === 'react-native'
    );
}
