import { DataSource, EntityMetadata } from 'typeorm';
import { Query } from 'typeorm/driver/Query';

import { getOwnedEntities, OWNER_CHECK_PLACEHOLDER } from '../entity/owner/owner-columns.decorator';
import { getScopeKeyColumns } from '../entity/owner/scope-key-column.decorator';

import { getDatabaseType, VendureDatabaseType } from './database-type';
import { isMysqlDatabase } from './timezone-utils';

type Escape = (name: string) => string;

/**
 * @description
 * The SQL of the owner check: at most one of the two owner columns is set.
 *
 * Exported for testing.
 */
export function buildOwnerCheckExpression(escape: Escape, storeColumn: string, sellerColumn: string): string {
    return `${escape(storeColumn)} IS NULL OR ${escape(sellerColumn)} IS NULL`;
}

/**
 * @description
 * The SQL of a scope key column: the source columns as text joined with `:`, with an empty string
 * for NULL. The expression is deterministic, as every database requires of a stored generated
 * column (Postgres rejects `CONCAT()`, which is not immutable there).
 *
 * Exported for testing.
 */
export function buildScopeKeyExpression(
    dbType: VendureDatabaseType,
    escape: Escape,
    columns: string[],
): string {
    if (isMysqlDatabase(dbType)) {
        const parts = columns.map(column => `COALESCE(CAST(${escape(column)} AS CHAR), '')`);
        return parts.length === 1 ? parts[0] : `CONCAT(${parts.join(`, ':', `)})`;
    }
    const textType = isSqliteFamily(dbType) ? 'TEXT' : 'VARCHAR';
    return columns.map(column => `COALESCE(CAST(${escape(column)} AS ${textType}), '')`).join(` || ':' || `);
}

function isSqliteFamily(dbType: VendureDatabaseType): boolean {
    return (
        dbType === 'sqlite' ||
        dbType === 'better-sqlite3' ||
        dbType === 'sqljs' ||
        dbType === 'capacitor' ||
        dbType === 'cordova' ||
        dbType === 'expo' ||
        dbType === 'nativescript' ||
        dbType === 'react-native'
    );
}

/**
 * @description
 * The owner check ({@link OwnerColumns}) and scope key columns ({@link ScopeKeyColumn}) are raw
 * SQL, which needs the database names of their columns and the database's quoting and casts.
 * Neither is known when the decorators run, so they are declared with a placeholder, which this
 * replaces once the entity metadata is built and before migrations and schema synchronization run.
 */
export function alignOwnerMetadata(dataSource: DataSource) {
    const dbType = getDatabaseType(dataSource);
    const escape: Escape = name => dataSource.driver.escape(name);
    const namingStrategy = dataSource.namingStrategy;
    for (const metadata of dataSource.entityMetadatas) {
        if (isOwnedEntity(metadata)) {
            const storeColumn = getDatabaseName(metadata, 'ownerStoreId');
            const sellerColumn = getDatabaseName(metadata, 'ownerSellerId');
            for (const check of metadata.checks) {
                if (check.expression === OWNER_CHECK_PLACEHOLDER) {
                    check.expression = buildOwnerCheckExpression(escape, storeColumn, sellerColumn);
                    check.name = namingStrategy.checkConstraintName(metadata.tableName, check.expression);
                }
            }
        }
        for (const config of getScopeKeyColumns()) {
            if (!metadata.inheritanceTree.includes(config.target as any)) {
                continue;
            }
            const column = metadata.findColumnWithPropertyName(config.propertyName);
            if (!column) {
                continue;
            }
            const sourceColumns = config.sourceProperties.map(property =>
                getDatabaseName(metadata, property),
            );
            column.asExpression = buildScopeKeyExpression(dbType, escape, sourceColumns);
        }
    }
}

/**
 * @description
 * TypeORM creates no check constraints on MySQL and MariaDB, although both enforce them (MySQL
 * from 8.0.16). This returns the queries which add the owner checks that are missing from the
 * database, and the queries which drop them again, for schema synchronization and for generated
 * migrations. It returns no queries for other databases.
 */
export async function getMissingOwnerCheckQueries(
    dataSource: DataSource,
): Promise<{ upQueries: Query[]; downQueries: Query[] }> {
    const upQueries: Query[] = [];
    const downQueries: Query[] = [];
    if (!isMysqlDatabase(getDatabaseType(dataSource))) {
        return { upQueries, downQueries };
    }
    const escape = (name: string) => dataSource.driver.escape(name);
    for (const metadata of dataSource.entityMetadatas) {
        if (!isOwnedEntity(metadata)) {
            continue;
        }
        const checks = metadata.checks.filter(check => check.expression !== OWNER_CHECK_PLACEHOLDER);
        if (checks.length === 0) {
            continue;
        }
        const rows: Array<{ name: string }> = await dataSource.query(
            'SELECT `CONSTRAINT_NAME` AS `name` FROM `INFORMATION_SCHEMA`.`TABLE_CONSTRAINTS` ' +
                "WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ? AND `CONSTRAINT_TYPE` = 'CHECK'",
            [metadata.tableName],
        );
        const existing = new Set(rows.map(row => row.name));
        const table = escape(metadata.tableName);
        for (const check of checks) {
            if (existing.has(check.name)) {
                continue;
            }
            const name = escape(check.name);
            upQueries.push(
                new Query(`ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${check.expression})`),
            );
            downQueries.push(new Query(`ALTER TABLE ${table} DROP CONSTRAINT ${name}`));
        }
    }
    return { upQueries, downQueries };
}

/**
 * @description
 * Adds the owner checks which are missing on MySQL and MariaDB. Runs after schema synchronization.
 */
export async function createMissingOwnerChecks(dataSource: DataSource) {
    const { upQueries } = await getMissingOwnerCheckQueries(dataSource);
    for (const query of upQueries) {
        await dataSource.query(query.query);
    }
}

function isOwnedEntity(metadata: EntityMetadata): boolean {
    for (const target of getOwnedEntities()) {
        if (metadata.inheritanceTree.includes(target)) {
            return true;
        }
    }
    return false;
}

function getDatabaseName(metadata: EntityMetadata, propertyName: string): string {
    const column = metadata.findColumnWithPropertyName(propertyName);
    if (!column) {
        throw new Error(`${metadata.name} has no column "${propertyName}"`);
    }
    return column.databaseName;
}
