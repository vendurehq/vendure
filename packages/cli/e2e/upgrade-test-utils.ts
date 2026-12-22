import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DataSource } from 'typeorm';

const requireHere = createRequire(__filename);

/** The folder of an installed package, whose `exports` may not include its package.json. */
export function packageDir(name: string): string {
    let dir = path.dirname(requireHere.resolve(name));
    while (!fs.existsSync(path.join(dir, 'package.json')) || readName(dir) !== name) {
        dir = path.dirname(dir);
    }
    return dir;
}

function readName(dir: string): string {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).name;
}

/**
 * The escaped name of a table for raw SQL, in the `schema` of the connection on Postgres. With
 * `prefixed`, the `entityPrefix` of the connection is added, as for the tables of entities.
 * TypeORM's migrations table has none.
 */
export function tablePath(dataSource: DataSource, table: string, { prefixed = true } = {}): string {
    const options = dataSource.options as { schema?: string; entityPrefix?: string };
    const name = prefixed ? `${options.entityPrefix ?? ''}${table}` : table;
    return [options.schema, name]
        .filter((part): part is string => !!part)
        .map(part => dataSource.driver.escape(part))
        .join('.');
}

/** The columns and the number of rows of each table of a database. See {@link tableSnapshot}. */
export type TableSnapshot = Record<string, { columns: string[]; rows: number }>;

/**
 * The tables of a database, with their columns (name, type and nullability, sorted) and their
 * number of rows: what a command that has nothing to do must leave unchanged. TypeORM's own
 * `typeorm_metadata` table is left out: a migration run creates it, empty, on Postgres.
 *
 * The tables are those of the `schema` of the connection on Postgres, and keep their
 * `entityPrefix`.
 *
 * It reads the catalog of each database type with SQL, not with `QueryRunner.getTables()`, which
 * fails on MariaDB without table names, and whose order of columns changes between reads on MySQL.
 *
 * @param db The fixture database type: `'sqlite'`, `'postgres'`, `'mysql'` or `'mariadb'`.
 */
export async function tableSnapshot(dataSource: DataSource, db: string): Promise<TableSnapshot> {
    const escape = (name: string) => dataSource.driver.escape(name);
    let columns: Array<{ tableName: string; columnName: string; type: string; nullable: unknown }>;
    if (db === 'sqlite') {
        const tables: Array<{ name: string }> = await dataSource.query(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        );
        columns = [];
        for (const { name } of tables) {
            const info: Array<{ name: string; type: string; notnull: number }> = await dataSource.query(
                `PRAGMA table_info(${escape(name)})`,
            );
            columns.push(
                ...info.map(c => ({
                    tableName: name,
                    columnName: c.name,
                    type: c.type,
                    nullable: !c.notnull,
                })),
            );
        }
    } else {
        const connectionSchema = (dataSource.options as { schema?: string }).schema;
        const schema =
            db !== 'postgres'
                ? 'DATABASE()'
                : connectionSchema
                  ? `'${connectionSchema}'`
                  : 'current_schema()';
        const type = db === 'postgres' ? 'c.data_type' : 'c.column_type';
        columns = await dataSource.query(
            `SELECT c.table_name AS ${escape('tableName')}, c.column_name AS ${escape('columnName')},
                    ${type} AS ${escape('type')}, c.is_nullable AS ${escape('nullable')}
               FROM information_schema.columns c
               JOIN information_schema.tables t
                 ON t.table_schema = c.table_schema AND t.table_name = c.table_name
              WHERE c.table_schema = ${schema} AND t.table_type = 'BASE TABLE'`,
        );
    }
    const snapshot: TableSnapshot = {};
    for (const { tableName, columnName, type, nullable } of columns) {
        if (tableName === 'typeorm_metadata') {
            continue;
        }
        snapshot[tableName] ??= { columns: [], rows: 0 };
        const isNullable = nullable === true || nullable === 'YES';
        snapshot[tableName].columns.push(`${columnName} ${type}${isNullable ? ' null' : ''}`);
    }
    for (const [table, entry] of Object.entries(snapshot)) {
        entry.columns.sort((a, b) => a.localeCompare(b));
        const [{ n }] = await dataSource.query(
            `SELECT COUNT(*) AS ${escape('n')} FROM ${tablePath(dataSource, table, { prefixed: false })}`,
        );
        entry.rows = Number(n);
    }
    return Object.fromEntries(Object.entries(snapshot).sort(([a], [b]) => a.localeCompare(b)));
}
