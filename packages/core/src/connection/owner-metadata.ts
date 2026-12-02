import { DataSource, EntityMetadata } from 'typeorm';
import { Query } from 'typeorm/driver/Query';

import {
    getOwnedEntities,
    getScopeKeyColumns,
    OWNER_CHECK_PLACEHOLDER,
} from '../entity/owner/owner-registry';

import { getDatabaseType, VendureDatabaseType } from './database-type';
import { isMysqlDatabase } from './timezone-utils';

type Escape = (name: string) => string;

/**
 * The referential actions which MySQL forbids on a foreign key over the base column of a stored
 * generated column.
 */
const FORBIDDEN_SCOPE_KEY_FK_ACTIONS = ['CASCADE', 'SET NULL', 'SET DEFAULT'];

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
            const error = findForbiddenScopeKeyForeignKey(metadata, config.propertyName, sourceColumns);
            if (error) {
                throw new Error(error);
            }
            column.asExpression = buildScopeKeyExpression(dbType, escape, sourceColumns);
        }
    }
}

/**
 * @description
 * Returns an error message when a relation whose join column is a source column of a scope key
 * uses a referential action which MySQL forbids on the base column of a stored generated column.
 * It applies on every database, so that an entity which works on one works on all of them.
 *
 * Exported for testing.
 */
export function findForbiddenScopeKeyForeignKey(
    metadata: Pick<EntityMetadata, 'name' | 'relations'>,
    scopeKeyProperty: string,
    sourceColumns: string[],
): string | undefined {
    for (const relation of metadata.relations) {
        const joinColumn = relation.joinColumns.find(column => sourceColumns.includes(column.databaseName));
        if (!joinColumn) {
            continue;
        }
        for (const [option, action] of [
            ['onDelete', relation.onDelete],
            ['onUpdate', relation.onUpdate],
        ] as const) {
            if (action && FORBIDDEN_SCOPE_KEY_FK_ACTIONS.includes(action.toUpperCase())) {
                return (
                    `${metadata.name}.${relation.propertyName} uses ${option}: '${action}', but its column ` +
                    `"${joinColumn.databaseName}" is a source of the scope key "${scopeKeyProperty}". ` +
                    'MySQL rejects CASCADE, SET NULL and SET DEFAULT on the base column of a generated ' +
                    "column. Use 'RESTRICT' or 'NO ACTION'."
                );
            }
        }
    }
    return undefined;
}

/**
 * @description
 * Whether a MySQL-family server enforces check constraints, from its `VERSION()`. MySQL ignores
 * them before 8.0.16 (and lists none), MariaDB enforces them from 10.2.1. MySQL drops a check
 * with `DROP CHECK`, MariaDB with `DROP CONSTRAINT`.
 *
 * Exported for testing.
 */
export function getMysqlCheckSupport(version: string): { enforcesChecks: boolean; isMariaDb: boolean } {
    const isMariaDb = /mariadb/i.test(version);
    const [major = 0, minor = 0, patch = 0] = (version.match(/^(\d+)\.(\d+)\.(\d+)/) ?? [])
        .slice(1)
        .map(Number);
    const atLeast = (a: number, b: number, c: number) =>
        major !== a ? major > a : minor !== b ? minor > b : patch >= c;
    return { enforcesChecks: isMariaDb ? atLeast(10, 2, 1) : atLeast(8, 0, 16), isMariaDb };
}

/**
 * @description
 * TypeORM creates no check constraints on MySQL and MariaDB, although both enforce them (MySQL
 * from 8.0.16). This returns the queries which add the owner checks that are missing from the
 * database, and the queries which drop them again, for schema synchronization and for generated
 * migrations. It returns no queries for other databases, nor for a MySQL server which ignores
 * check constraints.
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
    let support: ReturnType<typeof getMysqlCheckSupport> | undefined;
    for (const metadata of dataSource.entityMetadatas) {
        // Only the owner check: other checks of the entity may be written for another database.
        // It is matched by its expression rather than by object identity, which would break when
        // two copies of this module are loaded.
        if (!isOwnedEntity(metadata)) {
            continue;
        }
        const ownerCheckExpression = buildOwnerCheckExpression(
            escape,
            getDatabaseName(metadata, 'ownerStoreId'),
            getDatabaseName(metadata, 'ownerSellerId'),
        );
        const checks = metadata.checks.filter(check => check.expression === ownerCheckExpression);
        if (checks.length === 0) {
            continue;
        }
        if (!support) {
            const [{ version }] = await dataSource.query('SELECT VERSION() AS `version`');
            support = getMysqlCheckSupport(String(version));
            if (!support.enforcesChecks) {
                return { upQueries, downQueries };
            }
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
            const drop = support.isMariaDb ? 'DROP CONSTRAINT' : 'DROP CHECK';
            downQueries.push(new Query(`ALTER TABLE ${table} ${drop} ${name}`));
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
