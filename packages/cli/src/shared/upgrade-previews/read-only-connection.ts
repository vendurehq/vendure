import fs from 'node:fs';
import path from 'node:path';
import type { QueryRunner } from 'typeorm';

import { requireFromProjectCore } from '../project-core.js';

const SQLITE_TYPES = ['sqlite', 'better-sqlite3', 'sqljs'];
const POSTGRES_TYPES = ['postgres', 'aurora-postgres', 'cockroachdb'];
const MYSQL_TYPES = ['mysql', 'mariadb', 'aurora-mysql'];
/** `SQLITE_OPEN_READONLY` of SQLite, for the `flags` of the `sqlite` driver. */
const SQLITE_OPEN_READONLY = 0x00000001;

/**
 * The DataSource options of a read-only connection to the database of `dbConnectionOptions`:
 * without entities, migrations or subscribers, with no schema sync and no logging, and on SQLite,
 * opened read-only. A SQLite database file which does not exist is an error, rather than a new
 * empty database. The SQLite options `prepareDatabase` and `enableWAL` are dropped: both run on the
 * connection before it is read-only, and `enableWAL` changes the database file. The connection
 * options of the project stay as they are otherwise, so the previews see the `entityPrefix`, the
 * Postgres `schema` and the naming strategy.
 */
export function readOnlyDataSourceOptions(
    dbConnectionOptions: Record<string, unknown>,
    cwd: string,
): Record<string, unknown> {
    const type = String(dbConnectionOptions.type);
    const {
        prepareDatabase: _prepareDatabase,
        enableWAL: _enableWAL,
        ...projectOptions
    } = dbConnectionOptions;
    const options: Record<string, unknown> = {
        ...projectOptions,
        entities: [],
        migrations: [],
        subscribers: [],
        synchronize: false,
        migrationsRun: false,
        dropSchema: false,
        logging: false,
        cache: false,
    };
    if (SQLITE_TYPES.includes(type)) {
        const key = type === 'sqljs' ? 'location' : 'database';
        const file = dbConnectionOptions[key];
        if (typeof file !== 'string' || !file || file === ':memory:') {
            throw new Error(
                `The upgrade preview reads a database file, but the "${type}" connection has no file in "${key}".`,
            );
        }
        const resolved = path.resolve(cwd, file);
        if (!fs.existsSync(resolved)) {
            throw new Error(`The database file ${resolved} does not exist.`);
        }
        options[key] = resolved;
        if (type === 'better-sqlite3') {
            return { ...options, readonly: true, fileMustExist: true };
        }
        if (type === 'sqlite') {
            return { ...options, flags: SQLITE_OPEN_READONLY };
        }
        // sql.js reads the file into memory and writes it back only with autoSave
        return { ...options, autoSave: false, autoSaveCallback: undefined, useLocalForage: false };
    }
    if (POSTGRES_TYPES.includes(type) || MYSQL_TYPES.includes(type)) {
        return options;
    }
    throw new Error(`The upgrade preview does not support the "${type}" database.`);
}

/**
 * The statements which make the session read-only and start a read-only transaction, by database.
 * SQLite has no read-only transaction: `query_only` refuses every write of the connection.
 */
function readOnlyStatements(type: string): string[] {
    if (SQLITE_TYPES.includes(type)) {
        return ['PRAGMA query_only = ON', 'BEGIN'];
    }
    if (POSTGRES_TYPES.includes(type)) {
        return ['SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY', 'START TRANSACTION READ ONLY'];
    }
    return ['SET SESSION TRANSACTION READ ONLY', 'START TRANSACTION READ ONLY'];
}

/**
 * Opens a read-only connection to the database of `dbConnectionOptions` with the TypeORM of the
 * project's `@vendure/core`, which also loads the project's database driver, and runs `fn` with a
 * QueryRunner in a read-only transaction. The transaction is rolled back and the connection closed
 * afterwards. It works with a v3 project: it needs neither the v4 core nor the entities.
 */
export async function withReadOnlyConnection<T>(
    dbConnectionOptions: Record<string, unknown>,
    cwd: string,
    fn: (queryRunner: QueryRunner) => Promise<T>,
): Promise<T> {
    const { DataSource } = requireFromProjectCore<typeof import('typeorm')>('typeorm', cwd);
    const options = readOnlyDataSourceOptions(dbConnectionOptions, cwd);
    const dataSource = new DataSource(options as any);
    await dataSource.initialize();
    try {
        const queryRunner = dataSource.createQueryRunner();
        try {
            for (const statement of readOnlyStatements(String(options.type))) {
                await queryRunner.query(statement);
            }
            try {
                return await fn(queryRunner);
            } finally {
                // Ends the read-only transaction. A failing ROLLBACK is ignored, so that it does not
                // replace an error thrown by fn.
                await queryRunner.query('ROLLBACK').catch(() => undefined);
            }
        } finally {
            await queryRunner.release();
        }
    } finally {
        await dataSource.destroy();
    }
}
