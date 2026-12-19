/* eslint-disable no-console */
import { QueryRunner } from 'typeorm';

import { isMysqlDatabase, isPostgresDatabase } from '../connection/timezone-utils';

import { escTable, qualifiedTableName } from './v4_0_role_assignments';

/**
 * An `@EntityId()` column which gets a foreign key in v4.0 (#2318). Rows referring to a deleted
 * row must be cleaned up before the foreign key can be added.
 */
interface NewForeignKey {
    table: string;
    column: string;
    /** The table whose `id` the column holds. */
    references: string;
}

const ORDER_TAX_ZONE: NewForeignKey = { table: 'order', column: 'taxZoneId', references: 'zone' };

interface ColumnToConvert {
    /** The table path, as used in SQL, e.g. `vdr_order` or `myschema.order` */
    tablePath: string;
    column: string;
    isNullable: boolean;
    /** Whether the column is part of the primary key of its table. */
    isPrimary: boolean;
}

/**
 * @description
 * The result of {@link prepareEntityIdForeignKeys}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface EntityIdForeignKeyMigrationResult {
    /**
     * The columns converted to the `uuid` type, as `table.column`. Only on PostgreSQL and on
     * MariaDB 10.7+ with the UUID id strategy; empty otherwise.
     */
    convertedColumns: string[];
    /** The number of Orders whose `taxZoneId` referred to a deleted Zone and was set to `NULL`. */
    clearedOrderTaxZones: number;
}

/**
 * @description
 * v4.0 data migration for the new foreign key on `order.taxZoneId`, and for the type of
 * `@EntityId()` columns (#2318).
 *
 * Call it from your v4 migration **before** the generated statements, which add the foreign keys.
 * It does two things:
 *
 * 1. With the UUID id strategy on PostgreSQL, or on MariaDB 10.7+ (which has a native `uuid` type),
 *    it converts the `@EntityId()` columns which v3 created as `varchar` to `uuid`, keeping their
 *    data. These are `order.taxZoneId` and any such column of a plugin entity. The migration that
 *    `generateMigration()` writes drops and re-adds these columns instead, which deletes their data.
 *    `npx vendure migrate upgrade generate` leaves those statements out. In a migration generated
 *    any other way, delete them. On other databases, and with integer ids, the column types do not
 *    change.
 * 2. It removes the references to deleted rows, which the foreign key would reject: `order.taxZoneId`
 *    of a deleted Zone is set to `NULL`. The next tax calculation of the Order then uses the active
 *    tax Zone, as it would for any Zone change.
 *
 * The columns to convert are found from the entity metadata of the connection, so the migration
 * must run with your Vendure config, as `npx vendure migrate` does. The counts are returned and
 * logged. Table names honour the `entityPrefix` of the connection options and, on Postgres, the
 * `schema` option. It can be run again: it skips work which is done.
 *
 * Vendure v4 refuses to synchronize the schema until it has run.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function prepareEntityIdForeignKeys(
    queryRunner: QueryRunner,
): Promise<EntityIdForeignKeyMigrationResult> {
    const orderTable = qualifiedTableName(queryRunner, 'order');
    if (!(await queryRunner.hasTable(orderTable))) {
        throw new Error(
            `[v4 entity ids] Table "${orderTable}" not found. Check the entityPrefix and schema of ` +
                'your dbConnectionOptions.',
        );
    }
    const convertedColumns: string[] = [];
    // Converted first: PostgreSQL cannot compare a varchar column with a uuid primary key.
    for (const column of await findEntityIdColumnsToConvert(queryRunner)) {
        await convertToUuid(queryRunner, column);
        convertedColumns.push(`${column.tablePath}.${column.column}`);
        console.log(`[v4 entity ids] Converted ${column.tablePath}.${column.column} to uuid.`);
    }

    const clearedOrderTaxZones = await countOrphans(queryRunner, ORDER_TAX_ZONE);
    if (clearedOrderTaxZones) {
        await queryRunner.query(
            `UPDATE ${tableSql(queryRunner, ORDER_TAX_ZONE)} SET ${esc(queryRunner, 'taxZoneId')} = NULL ` +
                `WHERE ${orphanCondition(queryRunner, ORDER_TAX_ZONE)}`,
        );
    }
    console.log(
        `[v4 entity ids] Set order.taxZoneId to NULL on ${clearedOrderTaxZones} Order(s) of a deleted Zone.`,
    );

    return { convertedColumns, clearedOrderTaxZones };
}

/**
 * Throws if {@link prepareEntityIdForeignKeys} has work left to do. Vendure calls it before
 * synchronizing the schema: synchronize would drop and re-add the columns whose type changes,
 * deleting their data, and adding the foreign keys would fail on rows referring to deleted rows.
 * It only reads. Once the foreign keys exist it does not look for such rows, since the database
 * then rules them out.
 *
 * @internal
 */
export async function assertEntityIdColumnsMigrated(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable(qualifiedTableName(queryRunner, 'order')))) {
        // A new database
        return;
    }
    const toConvert = await findEntityIdColumnsToConvert(queryRunner);
    const problems: string[] = [];
    if (toConvert.length) {
        const columns = toConvert.map(c => `${c.tablePath}.${c.column}`).join(', ');
        problems.push(
            `${columns} must be converted to uuid, which synchronizing would do by dropping and ` +
                're-creating them, deleting their data',
        );
    }
    for (const foreignKey of [ORDER_TAX_ZONE]) {
        const tablePath = qualifiedTableName(queryRunner, foreignKey.table);
        // Compared only once the types match: PostgreSQL cannot compare varchar with uuid.
        if (toConvert.some(c => c.column === foreignKey.column && c.tablePath === tablePath)) {
            continue;
        }
        if (await hasForeignKey(queryRunner, foreignKey)) {
            continue;
        }
        const count = await countOrphans(queryRunner, foreignKey);
        if (count) {
            problems.push(
                `${count} row(s) of "${foreignKey.table}" refer to a deleted ${foreignKey.references}, ` +
                    'so the new foreign key cannot be added',
            );
        }
    }
    if (problems.length) {
        throw new Error(
            `The v4 entity id migration has not run: ${problems.join('; ')}. Set synchronize to false ` +
                'and run a migration which calls prepareEntityIdForeignKeys() before the generated ' +
                'statements. See https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/entity-id-columns',
        );
    }
}

/**
 * An `@EntityId()` column which the entity metadata declares as `uuid`, on a database with a native
 * `uuid` type.
 *
 * @internal
 */
export interface UuidIdColumn {
    /** The table path, as used in SQL, e.g. `vdr_order` or `myschema.order` */
    tablePath: string;
    column: string;
    isPrimary: boolean;
    /** Whether {@link prepareEntityIdForeignKeys} converts it, keeping its data. */
    converted: boolean;
}

/**
 * The result of {@link filterEntityIdColumnStatements}.
 *
 * @internal
 */
export interface EntityIdColumnStatements<T> {
    /** The statements to write, in their order. */
    kept: T[];
    /** The statements left out, which would delete the data of a converted column. */
    removed: T[];
    /**
     * Of the kept statements, each one which drops a `uuid` id column that the next statement adds
     * again, and which {@link prepareEntityIdForeignKeys} does not convert. Running it deletes the
     * data of the column.
     */
    unmatched: T[];
}

/**
 * The id columns of the connection's entities whose generated statements
 * {@link filterEntityIdColumnStatements} checks: every `uuid` column, each with whether
 * {@link prepareEntityIdForeignKeys} converts it. It finds them as the helper does, so the two
 * agree. Empty on databases without a native `uuid` type and with integer ids.
 *
 * @internal
 */
export async function findUuidIdColumns(queryRunner: QueryRunner): Promise<UuidIdColumn[]> {
    const converted = new Set(
        (await findEntityIdColumnsToConvert(queryRunner)).map(c => `${c.tablePath}.${c.column}`),
    );
    return [...findUuidColumns(queryRunner)].flatMap(([tablePath, columns]) =>
        [...columns].map(([column, { isPrimary }]) => ({
            tablePath,
            column,
            isPrimary,
            converted: converted.has(`${tablePath}.${column}`),
        })),
    );
}

/**
 * Leaves out of generated schema statements those which would delete the data that
 * {@link prepareEntityIdForeignKeys} keeps. TypeORM changes the type of a column by dropping it and
 * adding it again, so for each column the helper converts, the diff has a `DROP COLUMN` followed by
 * an `ADD` of the column. When the column is part of a composite primary key, the statements before
 * and after them also drop the key, re-create it without the column, and later drop and re-create
 * it with the column. These are left out too: with the column kept, the shortened key would reject
 * rows which differ only in that column. The other statements, such as those of indexes and foreign
 * keys, are kept.
 *
 * A drop and re-add of a `uuid` id column which the helper does not convert is kept, and returned
 * in `unmatched`, for the caller to report.
 *
 * Works with the statements of TypeORM's PostgreSQL and MySQL query runners, on statements of any
 * type through `sqlOf`.
 *
 * @internal
 */
export function filterEntityIdColumnStatements<T>(
    statements: T[],
    sqlOf: (statement: T) => string,
    columns: UuidIdColumn[],
): EntityIdColumnStatements<T> {
    const sqls = statements.map(statement => sqlOf(statement).trim());
    const parsed = sqls.map(parseAlterTable);
    const removed = new Set<number>();
    const unmatched: number[] = [];
    for (let i = 0; i < statements.length - 1; i++) {
        const drop = parsed[i];
        const add = parsed[i + 1];
        const dropped = drop && /^DROP COLUMN (?:IF EXISTS )?("[^"]+"|`[^`]+`)$/.exec(drop.rest);
        const added = add && /^ADD ("[^"]+"|`[^`]+`) /.exec(add.rest);
        if (!drop || !add || !dropped || !added || unquote(dropped[1]) !== unquote(added[1])) {
            continue;
        }
        if (!sameTable(drop.table, add.table)) {
            continue;
        }
        const name = unquote(dropped[1]);
        const column = columns.find(c => c.column === name && sameTable(drop.table, c.tablePath.split('.')));
        if (!column) {
            continue;
        }
        if (!column.converted) {
            unmatched.push(i);
            continue;
        }
        removed.add(i);
        removed.add(i + 1);
        if (column.isPrimary) {
            for (const index of primaryKeyStatementsAround(sqls, parsed, i, drop.table)) {
                removed.add(index);
            }
        }
    }
    return {
        kept: statements.filter((_, i) => !removed.has(i)),
        removed: statements.filter((_, i) => removed.has(i)),
        unmatched: unmatched.map(i => statements[i]),
    };
}

interface AlterTable {
    /** The table, unquoted: `[name]` or `[schema, name]` */
    table: string[];
    /** What follows the table */
    rest: string;
}

const QUOTED = '(?:"[^"]+"|`[^`]+`)';
const ALTER_TABLE = new RegExp(`^ALTER TABLE (${QUOTED}(?:\\.${QUOTED})?) ([\\s\\S]*)$`);

function parseAlterTable(sql: string): AlterTable | undefined {
    const match = ALTER_TABLE.exec(sql.trim());
    if (!match) {
        return;
    }
    const table = (match[1].match(new RegExp(QUOTED, 'g')) ?? []).map(unquote);
    return { table, rest: match[2].trim() };
}

function unquote(name: string): string {
    return name.slice(1, -1);
}

/** Whether two tables are the same: the same name, and the same schema when both name one. */
function sameTable(a: string[], b: string[]): boolean {
    if (a[a.length - 1] !== b[b.length - 1]) {
        return false;
    }
    return a.length < 2 || b.length < 2 || a[0] === b[0];
}

/**
 * The primary key statements that TypeORM writes around the drop and re-add of a primary key
 * column at `dropIndex`: before the drop, the key is dropped and re-created without the column,
 * which may be followed by the drops of the column's index, unique and check constraints. After the
 * add, the key is dropped and re-created with the column.
 */
function primaryKeyStatementsAround(
    sqls: string[],
    parsed: Array<AlterTable | undefined>,
    dropIndex: number,
    table: string[],
): number[] {
    // The names of the primary keys of the table: each key the statements drop is created again
    const keyNames = new Set(
        parsed.flatMap(p => {
            const match =
                p && sameTable(p.table, table) && /^ADD CONSTRAINT ("[^"]+") PRIMARY KEY /.exec(p.rest);
            return match ? [unquote(match[1])] : [];
        }),
    );
    const isPrimaryKeyStatement = (p: AlterTable | undefined) => {
        if (!p || !sameTable(p.table, table)) {
            return false;
        }
        const dropConstraint = /^DROP CONSTRAINT ("[^"]+")$/.exec(p.rest);
        return (
            /^(DROP PRIMARY KEY|ADD PRIMARY KEY \(|ADD CONSTRAINT "[^"]+" PRIMARY KEY \()/.test(p.rest) ||
            (!!dropConstraint && keyNames.has(unquote(dropConstraint[1])))
        );
    };
    // Before the drop: the drops of the column's index (which PostgreSQL writes without the table),
    // unique and check constraints, and before them at most two primary key statements
    const isDropOfColumnBlock = (i: number) =>
        parsed[i]
            ? sameTable(parsed[i].table, table) &&
              !isPrimaryKeyStatement(parsed[i]) &&
              /^DROP (CONSTRAINT|INDEX|CHECK) /.test(parsed[i].rest)
            : /^DROP INDEX /.test(sqls[i]);
    let before = dropIndex - 1;
    while (before >= 0 && isDropOfColumnBlock(before)) {
        before--;
    }
    const result: number[] = [];
    for (let i = before; i >= 0 && i > before - 2 && isPrimaryKeyStatement(parsed[i]); i--) {
        result.push(i);
    }
    // After the add: at most two primary key statements
    for (
        let i = dropIndex + 2;
        i < parsed.length && i < dropIndex + 4 && isPrimaryKeyStatement(parsed[i]);
        i++
    ) {
        result.push(i);
    }
    return result;
}

/**
 * Returns the columns which the entity metadata declares as `uuid` but which have another type
 * in the database. Under the UUID strategy, v3 created `@EntityId()` columns without a relation
 * as `varchar`. Only databases with a native `uuid` type have any: elsewhere, TypeORM stores a
 * `uuid` column as `varchar` anyway.
 */
async function findEntityIdColumnsToConvert(queryRunner: QueryRunner): Promise<ColumnToConvert[]> {
    const uuidColumnsByTable = findUuidColumns(queryRunner);
    if (!uuidColumnsByTable.size) {
        // Integer ids, or no native uuid type
        return [];
    }
    const tables = new Map(
        (await queryRunner.getTables([...uuidColumnsByTable.keys()])).map(t => [tableName(t.name), t]),
    );
    const result: ColumnToConvert[] = [];
    for (const [tablePath, columns] of uuidColumnsByTable) {
        const table = tables.get(tableName(tablePath));
        for (const [column, { isPrimary }] of columns) {
            const tableColumn = table?.findColumnByName(column);
            if (tableColumn && tableColumn.type !== 'uuid') {
                result.push({ tablePath, column, isNullable: tableColumn.isNullable, isPrimary });
            }
        }
    }
    return result;
}

/**
 * The columns which the entity metadata declares as `uuid`, by table path, on a database with a
 * native `uuid` type. Empty on other databases.
 */
function findUuidColumns(queryRunner: QueryRunner): Map<string, Map<string, { isPrimary: boolean }>> {
    const { driver, entityMetadatas } = queryRunner.connection;
    // Several entities can share a table (single table inheritance, channel assignment entities)
    const uuidColumnsByTable = new Map<string, Map<string, { isPrimary: boolean }>>();
    if (driver.normalizeType({ type: 'uuid' }) !== 'uuid') {
        return uuidColumnsByTable;
    }
    for (const metadata of entityMetadatas) {
        if (metadata.tableType === 'view') {
            continue;
        }
        for (const column of metadata.columns) {
            if (!column.isVirtual && driver.normalizeType(column) === 'uuid') {
                const columns = uuidColumnsByTable.get(metadata.tablePath) ?? new Map();
                const isPrimary = columns.get(column.databaseName)?.isPrimary || column.isPrimary;
                columns.set(column.databaseName, { isPrimary });
                uuidColumnsByTable.set(metadata.tablePath, columns);
            }
        }
    }
    return uuidColumnsByTable;
}

async function convertToUuid(queryRunner: QueryRunner, column: ColumnToConvert) {
    const type = queryRunner.connection.driver.options.type;
    const table = escTable(queryRunner, column.tablePath);
    const name = esc(queryRunner, column.column);
    let sql: string;
    if (isPostgresDatabase(type) || type === 'cockroachdb') {
        sql = `ALTER TABLE ${table} ALTER COLUMN ${name} TYPE uuid USING ${name}::uuid`;
    } else if (isMysqlDatabase(type)) {
        // MariaDB 10.7+. MODIFY keeps the primary key and the indexes of the column.
        sql = `ALTER TABLE ${table} MODIFY ${name} uuid ${column.isNullable ? 'NULL' : 'NOT NULL'}`;
    } else {
        throw new Error(
            `[v4 entity ids] Converting ${column.tablePath}.${column.column} to uuid is not supported ` +
                `on "${type}". Convert it in your migration before the generated statements.`,
        );
    }
    try {
        await queryRunner.query(sql);
    } catch (e: any) {
        throw new Error(
            `[v4 entity ids] Could not convert ${column.tablePath}.${column.column} to uuid: ` +
                `${String(e?.message)}. If a value is rejected, each value of the column must be a ` +
                'UUID or NULL.',
        );
    }
}

async function hasForeignKey(queryRunner: QueryRunner, foreignKey: NewForeignKey): Promise<boolean> {
    const table = await queryRunner.getTable(qualifiedTableName(queryRunner, foreignKey.table));
    return !!table?.foreignKeys.some(
        fk => fk.columnNames.length === 1 && fk.columnNames[0] === foreignKey.column,
    );
}

/** The table name without the schema, as TypeORM reports it for tables of the current schema. */
function tableName(tablePath: string): string {
    return tablePath.split('.').pop() as string;
}

function tableSql(queryRunner: QueryRunner, foreignKey: NewForeignKey): string {
    return escTable(queryRunner, qualifiedTableName(queryRunner, foreignKey.table));
}

/** The condition matching rows which refer to a row that no longer exists. */
function orphanCondition(queryRunner: QueryRunner, foreignKey: NewForeignKey): string {
    const name = esc(queryRunner, foreignKey.column);
    const referenced = escTable(queryRunner, qualifiedTableName(queryRunner, foreignKey.references));
    // The outer table is referenced by its name without the schema, which every supported
    // database accepts inside a correlated subquery.
    const outer = esc(queryRunner, tableName(qualifiedTableName(queryRunner, foreignKey.table)));
    const ref = esc(queryRunner, 'referenced');
    return (
        `${outer}.${name} IS NOT NULL AND NOT EXISTS (` +
        `SELECT 1 FROM ${referenced} ${ref} WHERE ${ref}.${esc(queryRunner, 'id')} = ${outer}.${name})`
    );
}

async function countOrphans(queryRunner: QueryRunner, foreignKey: NewForeignKey): Promise<number> {
    const rows = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc(queryRunner, 'c')} FROM ${tableSql(queryRunner, foreignKey)} ` +
            `WHERE ${orphanCondition(queryRunner, foreignKey)}`,
    );
    return Number(rows[0].c);
}

function esc(queryRunner: QueryRunner, name: string): string {
    return queryRunner.connection.driver.escape(name);
}
