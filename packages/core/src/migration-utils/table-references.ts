import { isMysqlDatabase, isPostgresDatabase } from '../connection/timezone-utils';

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
 * metadata, which may have no constraint. With `foreignKeysOnly`, only those of the foreign keys.
 *
 * @internal
 */
export async function findTableReferences(
    sql: MigrationSql,
    referenced: string[],
    options: { foreignKeysOnly?: boolean } = {},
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
    // Querying the catalog directly for the current database/schema avoids TypeORM's getTables()
    // without arguments, which on MySQL/MariaDB builds a huge UNION over every table in every
    // database on the server and times out when many databases exist.
    const type = connection.options.type;
    const referencedNames = [...names.keys()];
    if (referencedNames.length && isMysqlDatabase(type)) {
        const rows = await sql.rows<{ table: string; column: string; referenced: string }>(
            `SELECT TABLE_NAME AS \`table\`, COLUMN_NAME AS \`column\`, REFERENCED_TABLE_NAME AS \`referenced\`
             FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
             WHERE TABLE_SCHEMA = DATABASE()
               AND REFERENCED_TABLE_SCHEMA = DATABASE()
               AND REFERENCED_TABLE_NAME IN (:...referenced)
             ORDER BY TABLE_NAME, COLUMN_NAME`,
            { referenced: referencedNames },
        );
        for (const row of rows) {
            const referencedTable = names.get(row.referenced);
            if (referencedTable) {
                add(row.table, row.column, referencedTable);
            }
        }
    } else if (referencedNames.length && isPostgresDatabase(type)) {
        const { schema } = connection.options as { schema?: string };
        const rows = await sql.rows<{
            schema: string;
            table: string;
            column: string;
            referenced: string;
        }>(
            `SELECT src_ns.nspname AS "schema", src.relname AS "table", src_att.attname AS "column", ref.relname AS "referenced"
             FROM pg_constraint con
             JOIN pg_class src ON src.oid = con.conrelid
             JOIN pg_namespace src_ns ON src_ns.oid = src.relnamespace
             JOIN pg_class ref ON ref.oid = con.confrelid
             JOIN pg_namespace ref_ns ON ref_ns.oid = ref.relnamespace
             JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
             JOIN pg_attribute src_att ON src_att.attrelid = con.conrelid AND src_att.attnum = k.attnum
             WHERE con.contype = 'f'
               AND src_ns.nspname = ${schema ? ':schema' : 'current_schema()'}
               AND ref_ns.nspname = ${schema ? ':schema' : 'current_schema()'}
               AND ref.relname IN (:...referenced)
             ORDER BY src.relname, src_att.attname`,
            schema ? { schema, referenced: referencedNames } : { referenced: referencedNames },
        );
        for (const row of rows) {
            const referencedTable = names.get(row.referenced);
            if (referencedTable) {
                add(schema ? `${row.schema}.${row.table}` : row.table, row.column, referencedTable);
            }
        }
    } else {
        for (const table of await queryRunner.getTables()) {
            for (const foreignKey of table.foreignKeys) {
                const referencedTable = names.get(lastSegment(foreignKey.referencedTableName));
                if (referencedTable) {
                    foreignKey.columnNames.forEach(column => add(table.name, column, referencedTable));
                }
            }
        }
    }
    for (const metadata of options.foreignKeysOnly ? [] : connection.entityMetadatas) {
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
