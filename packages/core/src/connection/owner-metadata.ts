import { ID, Type } from '@vendure/common/lib/shared-types';
import { DataSource, EntityManager, EntityMetadata } from 'typeorm';
import { Query } from 'typeorm/driver/Query';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';

import { Logger } from '../config/logger/vendure-logger';
import {
    AtMostOneCheckConfig,
    getAtMostOneChecks,
    getOwnedVia,
    getScopedEntities,
    getScopeKeyColumns,
} from '../entity/scoped-entity-registry';

import { getDatabaseType, VendureDatabaseType } from './database-type';
import { isMysqlDatabase, isPostgresDatabase } from './timezone-utils';

type Escape = (name: string) => string;

/**
 * The referential actions which MySQL forbids on a foreign key over the base column of a stored
 * generated column.
 */
const FORBIDDEN_SCOPE_KEY_FK_ACTIONS = ['CASCADE', 'SET NULL', 'SET DEFAULT'];

/**
 * @description
 * The SQL of a check that at most one of two columns is set, such as the owner check of the
 * owner columns.
 *
 * Exported for testing.
 */
export function buildAtMostOneCheckExpression(
    escape: Escape,
    firstColumn: string,
    secondColumn: string,
): string {
    return `${escape(firstColumn)} IS NULL OR ${escape(secondColumn)} IS NULL`;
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
    const textType = isPostgresDatabase(dbType) ? 'VARCHAR' : isSqliteFamily(dbType) ? 'TEXT' : undefined;
    if (!textType) {
        throw new Error(`Scope key columns are not supported on the "${String(dbType)}" database`);
    }
    return columns.map(column => `COALESCE(CAST(${escape(column)} AS ${textType}), '')`).join(` || ':' || `);
}

function isSqliteFamily(dbType: VendureDatabaseType): boolean {
    return dbType === 'sqlite' || dbType === 'better-sqlite3' || dbType === 'sqljs';
}

/**
 * @description
 * The owner check ({@link OwnedColumns}) and scope key columns ({@link ScopeKeyColumn}) are raw
 * SQL, which needs the database names of their columns and the database's quoting and casts.
 * Neither is known when the decorators run, so they are declared with a placeholder, which this
 * replaces once the entity metadata is built and before migrations and schema synchronization run.
 */
export function alignOwnerMetadata(dataSource: DataSource) {
    const dbType = getDatabaseType(dataSource);
    const escape: Escape = name => dataSource.driver.escape(name);
    const namingStrategy = dataSource.namingStrategy;
    for (const metadata of dataSource.entityMetadatas) {
        const ownedViaError = findOwnedViaError(metadata);
        if (ownedViaError) {
            throw new Error(ownedViaError);
        }
        for (const config of getAtMostOneChecksOf(metadata)) {
            const expression = buildAtMostOneExpression(escape, metadata, config);
            for (const check of metadata.checks) {
                if (check.expression === config.placeholder) {
                    check.expression = expression;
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
            moveAfterSourceColumns(metadata, column);
        }
    }
}

/**
 * @description
 * Returns an error message when the {@link OwnedVia} declaration of an entity does not match its
 * metadata: the relation must be a many-to-one relation to the declared parent entity, with a
 * `<relation>Id` column. A wrong declaration would otherwise only show as a Seller reading no rows,
 * or as an SQL error from the join on the missing column.
 *
 * Exported for testing.
 */
export function findOwnedViaError(
    metadata: Pick<EntityMetadata, 'name' | 'target' | 'relations' | 'findColumnsWithPropertyPath'>,
): string | undefined {
    const config =
        typeof metadata.target === 'function' ? getOwnedVia(metadata.target as Type<any>) : undefined;
    if (!config) {
        return undefined;
    }
    const parent = config.entity();
    const declaration = `${metadata.name} is declared with @OwnedVia(() => ${parent.name}, '${config.relation}')`;
    const relation = metadata.relations.find(r => r.propertyName === config.relation);
    if (!relation) {
        return `${declaration}, but it has no relation "${config.relation}".`;
    }
    if (relation.relationType !== 'many-to-one') {
        return `${declaration}, but "${config.relation}" is a ${relation.relationType} relation, not many-to-one.`;
    }
    if (!relation.inverseEntityMetadata.inheritanceTree.includes(parent)) {
        return `${declaration}, but "${config.relation}" relates to ${relation.inverseEntityMetadata.name}.`;
    }
    const foreignKey = `${config.relation}Id`;
    if (!metadata.findColumnsWithPropertyPath(foreignKey).length) {
        return `${declaration}, but it has no "${foreignKey}" column. Declare it with @EntityId().`;
    }
    return undefined;
}

/**
 * @description
 * Moves a generated column to the end of its entity's columns. Schema synchronization and
 * generated migrations add the new columns of an existing table in this order, and a generated
 * column can only be added after the columns it is built from. A scope key column is registered
 * when its decorator runs, while the owner columns it is built from are only registered at
 * bootstrap (see setEntityIdColumnTypes()), so it would otherwise come first.
 */
function moveAfterSourceColumns(metadata: EntityMetadata, column: ColumnMetadata) {
    for (const columns of [metadata.columns, metadata.ownColumns]) {
        const index = columns.indexOf(column);
        if (index !== -1 && index !== columns.length - 1) {
            columns.splice(index, 1);
            columns.push(column);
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
    // A single-table inheritance child shares its parent's table and checks
    const seen = new Set<string>();
    const targets = new Set(getAtMostOneChecks().map(config => config.target));
    for (const metadata of getTableMetadatas(dataSource, targets)) {
        const configs = getAtMostOneChecksOf(metadata);
        if (metadata.checks.some(check => configs.some(config => check.expression === config.placeholder))) {
            throw new Error(
                `The owner check of ${metadata.name} was not set up. Create the DataSource with ` +
                    'initializeDataSource(), which fills in the owner check for the database.',
            );
        }
        // Only the checks Vendure declares: other checks of the entity may be written for another
        // database. They are the checks whose expression equals the one alignOwnerMetadata()
        // wrote, rebuilt here from the same column names.
        const expressions = configs.map(config => buildAtMostOneExpression(escape, metadata, config));
        const checks = metadata.checks.filter(
            check =>
                expressions.includes(check.expression ?? '') &&
                !seen.has(`${metadata.tableName}:${check.name}`),
        );
        if (checks.length === 0) {
            continue;
        }
        if (!support) {
            const [{ version }] = await dataSource.query('SELECT VERSION() AS `version`');
            support = getMysqlCheckSupport(String(version));
            if (!support.enforcesChecks) {
                warnChecksNotEnforced(String(version));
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
            seen.add(`${metadata.tableName}:${check.name}`);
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

let warnedChecksNotEnforced = false;

function warnChecksNotEnforced(version: string) {
    if (warnedChecksNotEnforced) {
        return;
    }
    warnedChecksNotEnforced = true;
    Logger.warn(
        `MySQL ${version} does not enforce check constraints, so the database does not stop an ` +
            'owned entity from having both a Store and a Seller owner. MySQL enforces them from 8.0.16.',
        'TypeORM',
    );
}

/**
 * @description
 * Adds the owner checks which are missing on MySQL and MariaDB. Runs after schema synchronization.
 *
 * When two processes synchronize at once, both may try to add the same check. A failure is
 * ignored when the check exists afterwards. Otherwise, for example when existing rows have both
 * owners set, the error names the table and the columns.
 */
export async function createMissingOwnerChecks(dataSource: DataSource) {
    const { upQueries } = await getMissingOwnerCheckQueries(dataSource);
    for (const query of upQueries) {
        try {
            await dataSource.query(query.query);
        } catch (e: any) {
            const stillMissing = (await getMissingOwnerCheckQueries(dataSource)).upQueries.some(
                q => q.query === query.query,
            );
            if (stillMissing) {
                throw new Error(
                    `Could not add the owner check (${query.query}): ${String(e?.message ?? e)}. ` +
                        'Rows which have both columns of the check set must be corrected first.',
                );
            }
        }
    }
}

/**
 * @description
 * Returns the names of the tables of {@link Owned} entities with at least one row owned by the
 * given Store or Seller. A Store or Seller which still owns rows cannot be deleted, because the
 * owner foreign keys use NO ACTION. The tables of the `except` entities are not checked: the caller
 * deletes their owned rows itself, such as the Roles of a Store.
 *
 * @internal
 */
export async function findTablesOwnedBy(
    manager: EntityManager,
    owner: { kind: 'store'; storeId: ID } | { kind: 'seller'; sellerId: ID },
    except: Array<Type<any>> = [],
): Promise<string[]> {
    const [property, id] =
        owner.kind === 'store' ? ['ownerStoreId', owner.storeId] : ['ownerSellerId', owner.sellerId];
    const tables: string[] = [];
    for (const metadata of getOwnedTableMetadatas(manager.connection)) {
        if (except.includes(metadata.target as Type<any>)) {
            continue;
        }
        const owned = await manager
            .createQueryBuilder(metadata.target, 'owned')
            .where(`owned.${property} = :id`, { id })
            .getExists();
        if (owned) {
            tables.push(metadata.tableName);
        }
    }
    return tables;
}

/**
 * @description
 * Returns the names of the tables of {@link StoreRecord} entities with at least one row in the
 * given Store. A Store which still has records cannot be deleted, because the `storeId` foreign
 * keys use RESTRICT.
 *
 * @internal
 */
export async function findTablesWithStoreRecords(
    manager: EntityManager,
    storeId: ID,
    except: Array<Type<any>> = [],
): Promise<string[]> {
    const tables: string[] = [];
    const entities = new Set(
        Array.from(getScopedEntities('storeRecord')).filter(entity => !except.includes(entity)),
    );
    for (const metadata of getTableMetadatas(manager.connection, entities)) {
        const exists = await manager
            .createQueryBuilder(metadata.target, 'record')
            .where('record.storeId = :storeId', { storeId })
            .getExists();
        if (exists) {
            tables.push(metadata.tableName);
        }
    }
    return tables;
}

/**
 * The metadata of each table of an owned entity: views and single-table inheritance children,
 * which share their parent's table, are left out.
 */
function getOwnedTableMetadatas(dataSource: DataSource): EntityMetadata[] {
    return getTableMetadatas(dataSource, getScopedEntities('owned'));
}

/**
 * The at-most-one checks which apply to the entity: its owner check, and those declared with
 * `AtMostOneOf`, also on a parent class.
 */
function getAtMostOneChecksOf(metadata: EntityMetadata): AtMostOneCheckConfig[] {
    return getAtMostOneChecks().filter(config => metadata.inheritanceTree.includes(config.target));
}

function buildAtMostOneExpression(escape: Escape, metadata: EntityMetadata, config: AtMostOneCheckConfig) {
    const [first, second] = config.properties.map(property => getDatabaseName(metadata, property));
    return buildAtMostOneCheckExpression(escape, first, second);
}

/**
 * The metadata of each table of an entity which is, or inherits from, one of the given targets.
 */
function getTableMetadatas(dataSource: DataSource, targets: ReadonlySet<Type<any>>): EntityMetadata[] {
    return dataSource.entityMetadatas.filter(
        metadata =>
            metadata.tableType !== 'entity-child' &&
            metadata.tableType !== 'view' &&
            metadata.inheritanceTree.some(target => targets.has(target as Type<any>)),
    );
}

function getDatabaseName(metadata: EntityMetadata, propertyName: string): string {
    const column = metadata.findColumnWithPropertyName(propertyName);
    if (!column) {
        throw new Error(`${metadata.name} has no column "${propertyName}"`);
    }
    return column.databaseName;
}
