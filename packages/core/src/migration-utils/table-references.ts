import { QueryRunner } from 'typeorm';

import { MigrationSql } from './migration-sql';

// Shared by the helpers which move or remove the rows of a Store: they must find every column
// which references it, also those of plugin entities.

/**
 * A column which references one of the given tables.
 *
 * @internal
 */
export interface TableReference {
    /** The table, as `getTables()` or the entity metadata name it, which may be qualified */
    table: string;
    column: string;
    /** The referenced table, without a schema or prefix: one of those asked for */
    references: string;
    /** Whether the table is the junction table of a many-to-many relation */
    junction: boolean;
}

/**
 * The last segment of a qualified table name.
 *
 * @internal
 */
export function lastSegment(name: string): string {
    return name.split('.').pop() ?? name;
}

/**
 * The columns which reference one of the `referenced` tables (names without the `entityPrefix`):
 * those of the database's foreign keys, and those of the ManyToOne relations of the entity
 * metadata, which may have no constraint.
 *
 * @internal
 */
export async function findTableReferences(
    sql: MigrationSql,
    referenced: string[],
): Promise<TableReference[]> {
    const { queryRunner } = sql;
    const connection = queryRunner.connection;
    const names = new Map(referenced.map(name => [lastSegment(sql.qualified(name)), name]));
    const junctions = new Set(
        connection.entityMetadatas.filter(m => m.tableType === 'junction').map(m => lastSegment(m.tablePath)),
    );
    const references = new Map<string, TableReference>();
    const add = (table: string, column: string, referencedTable: string) => {
        const name = lastSegment(table);
        const key = `${name}.${column}`;
        if (!references.has(key)) {
            references.set(key, {
                table,
                column,
                references: referencedTable,
                junction: junctions.has(name),
            });
        }
    };
    // Without names, getTables() reads every database of a MySQL or MariaDB server, and every
    // schema of a Postgres database, so the tables of others are left out
    const current = await currentNamespace(queryRunner);
    const isOwn = (database?: string, schema?: string) =>
        (current.database == null || database == null || database === current.database) &&
        (current.schema == null || schema == null || schema === current.schema);
    for (const table of await queryRunner.getTables()) {
        if (!isOwn(table.database, table.schema)) {
            continue;
        }
        for (const foreignKey of table.foreignKeys) {
            if (!isOwn(foreignKey.referencedDatabase, foreignKey.referencedSchema)) {
                continue;
            }
            const referencedTable = names.get(lastSegment(foreignKey.referencedTableName));
            if (referencedTable) {
                foreignKey.columnNames.forEach(column => add(table.name, column, referencedTable));
            }
        }
    }
    for (const metadata of connection.entityMetadatas) {
        for (const relation of metadata.manyToOneRelations) {
            const referencedTable = names.get(lastSegment(relation.inverseEntityMetadata.tablePath));
            if (referencedTable) {
                relation.joinColumns.forEach(column =>
                    add(metadata.tablePath, column.databaseName, referencedTable),
                );
            }
        }
    }
    return [...references.values()];
}

/** The database and schema of the connection, where the driver has them. */
async function currentNamespace(queryRunner: QueryRunner): Promise<{ database?: string; schema?: string }> {
    const type = queryRunner.connection.options.type;
    if (type === 'mysql' || type === 'mariadb') {
        const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
        return { database: row?.database ?? undefined };
    }
    if (type === 'postgres') {
        const [row] = await queryRunner.query(
            'SELECT current_database() AS "database", current_schema() AS "schema"',
        );
        return { database: row?.database ?? undefined, schema: row?.schema ?? undefined };
    }
    return {};
}
