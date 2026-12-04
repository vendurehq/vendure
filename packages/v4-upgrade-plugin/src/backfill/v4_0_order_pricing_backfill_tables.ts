import { ID } from '@vendure/common/lib/shared-types';
import { randomUUID } from 'crypto';
import { EntityMetadata, QueryRunner } from 'typeorm';

import { V4_UPGRADE_LAYOUT_1 } from '../layouts/layout-1';
import { V4StagingEntity, V4UpgradeLayout } from '../layouts/types';

// The database side of the 3.x pre-backfill, ported from @vendure/core 4.0
// (migration-utils/v4_0_order_pricing_backfill_tables.ts, Linear OSS-1833). The changes: the
// entities are looked up by name, a v4 property that 3.x lacks reads the layout's staging column,
// and every write goes to a staging column, so no value that 3.x reads changes (OSS-1836).

/** The rows to update in one table: the ID and a value per column, by property name. */
export interface BackfillUpdateRow {
    id: ID;
    values: Record<string, unknown>;
}

/** Parses a value that a driver returns as a string (bigint, numeric). */
export const num = (value: unknown): number | null => (value == null ? null : Number(value));
/** Parses a `simple-json` value. */
export const json = <T>(value: unknown): T | null =>
    typeof value === 'string' ? (JSON.parse(value) as T) : ((value as T) ?? null);

export class BackfillTables {
    readonly isPostgres: boolean;
    readonly isSqlite: boolean;
    readonly isMysql: boolean;
    /**
     * Whether the primary keys are integers that the database generates in insertion order. With
     * UUIDs, only `createdAt` orders the rows.
     */
    readonly idsAreOrdered: boolean;
    readonly order: EntityMetadata;
    readonly line: EntityMetadata;
    readonly shipping: EntityMetadata;
    readonly surcharge: EntityMetadata;
    readonly cancellation: EntityMetadata;
    readonly history: EntityMetadata;
    readonly modification: EntityMetadata;
    readonly modificationLine: EntityMetadata;
    readonly stagedSurcharge: EntityMetadata;

    constructor(
        private queryRunner: QueryRunner,
        readonly layout: V4UpgradeLayout = V4_UPGRADE_LAYOUT_1,
    ) {
        const connection = queryRunner.connection;
        this.isPostgres = connection.options.type === 'postgres';
        this.isMysql = ['mysql', 'mariadb', 'aurora-mysql'].includes(connection.options.type);
        this.isSqlite = ['sqlite', 'sqljs', 'better-sqlite3', 'capacitor', 'cordova', 'expo'].includes(
            connection.options.type,
        );
        this.order = connection.getMetadata('Order');
        this.line = connection.getMetadata('OrderLine');
        this.shipping = connection.getMetadata('ShippingLine');
        this.surcharge = connection.getMetadata('Surcharge');
        this.cancellation = connection.getMetadata('CancellationLine');
        this.history = connection.getMetadata('OrderHistoryEntry');
        this.modification = connection.getMetadata('OrderModification');
        this.modificationLine = connection.getMetadata('OrderModificationLine');
        this.stagedSurcharge = connection.getMetadata('V4StagedSurcharge');
        this.idsAreOrdered = !isUuidPrimaryKey(this.order);
    }

    esc(name: string): string {
        return this.queryRunner.connection.driver.escape(name);
    }

    table(metadata: EntityMetadata): string {
        return this.path(metadata.tablePath);
    }

    /** A table path such as `schema.table`, escaped. */
    path(tablePath: string): string {
        return tablePath
            .split('.')
            .map(part => this.esc(part))
            .join('.');
    }

    /**
     * On MySQL and MariaDB `updatedAt` is `ON UPDATE CURRENT_TIMESTAMP`, so a raw UPDATE would
     * set it on every row. Setting it to itself keeps it: the backfill doesn't change the order,
     * and the high-water mark of a later run reads it.
     */
    keepUpdatedAt(metadata: EntityMetadata, alias = ''): string {
        const column = metadata.updateDateColumn;
        if (!this.isMysql || !column) {
            return '';
        }
        const name = `${alias}${this.esc(column.databaseName)}`;
        return `, ${name} = ${name}`;
    }

    /** The database name of a column or of a relation's join column, e.g. `order` → `orderId`. */
    columnName(metadata: EntityMetadata, propertyName: string): string {
        const column = this.columnOf(metadata, propertyName);
        if (!column) {
            throw new Error(`Could not find the ${metadata.name}.${propertyName} column`);
        }
        return column.databaseName;
    }

    col(metadata: EntityMetadata, propertyName: string): string {
        return this.esc(this.columnName(metadata, propertyName));
    }

    discriminator(metadata: EntityMetadata): string {
        const column = metadata.discriminatorColumn;
        if (!column) {
            throw new Error(`${metadata.name} has no discriminator column`);
        }
        return this.esc(column.databaseName);
    }

    param(index: number): string {
        return this.queryRunner.connection.driver.createParameter('p', index);
    }

    /** Whether the database has the column, for the columns that only some 3.x versions have. */
    hasColumn(metadata: EntityMetadata, propertyName: string): Promise<boolean> {
        return this.queryRunner.hasColumn(metadata.tablePath, this.columnName(metadata, propertyName));
    }

    /**
     * The staging property that holds a v4 property on 3.x, if the layout has one. The `CancellationLine`
     * rows share the columns of `OrderLineReference`.
     */
    staged(metadata: EntityMetadata, propertyName: string): string | undefined {
        const entity = (
            metadata.name === 'CancellationLine' ? 'OrderLineReference' : metadata.name
        ) as V4StagingEntity;
        return this.layout.columns.find(c => c.entity === entity && c.v4Name === propertyName)?.propertyName;
    }

    /**
     * The property that a write of a v4 property goes to: its staging column. Only the staging
     * columns and the staged surcharge table are written, so a property without one is an error.
     */
    writeProperty(metadata: EntityMetadata, propertyName: string): string {
        if (metadata === this.stagedSurcharge || metadata.name === 'V4StagedSurcharge') {
            return propertyName;
        }
        const staged = this.staged(metadata, propertyName);
        if (!staged) {
            throw new Error(
                `The pre-backfill only writes staging columns, and ${metadata.name}.${propertyName} has none`,
            );
        }
        return staged;
    }

    private columnOf(metadata: EntityMetadata, propertyName: string) {
        return this.ownColumnOf(metadata, propertyName) ?? this.stagedColumnOf(metadata, propertyName);
    }

    private stagedColumnOf(metadata: EntityMetadata, propertyName: string) {
        const staged = this.staged(metadata, propertyName);
        return staged ? this.ownColumnOf(metadata, staged) : undefined;
    }

    /** The column of a property, or of a relation's join column, e.g. `order` or `orderId`. */
    private ownColumnOf(metadata: EntityMetadata, propertyName: string) {
        return (
            metadata.findColumnWithPropertyName(propertyName) ??
            metadata.findRelationWithPropertyPath(propertyName)?.joinColumns[0] ??
            (propertyName.endsWith('Id')
                ? metadata.findRelationWithPropertyPath(propertyName.slice(0, -2))?.joinColumns[0]
                : undefined)
        );
    }

    /** A value as the driver stores it in the column: JSON as text, dates and booleans per database. */
    value(metadata: EntityMetadata, propertyName: string, value: unknown): unknown {
        if (value === undefined || value === null) {
            return null;
        }
        const column = this.columnOf(metadata, propertyName);
        return column ? this.queryRunner.connection.driver.preparePersistentValue(value, column) : value;
    }

    /** A date as TypeORM reads it from the column, so a database without time zones reads as UTC. */
    date(metadata: EntityMetadata, propertyName: string, value: unknown): Date | undefined {
        if (value == null) {
            return undefined;
        }
        const column = this.columnOf(metadata, propertyName);
        const hydrated = column
            ? this.queryRunner.connection.driver.prepareHydratedValue(value, column)
            : value;
        return hydrated instanceof Date ? hydrated : new Date(hydrated as string);
    }

    /** The same tables, for another connection. */
    /**
     * `column >= mark`, compared in the database: `mark` is an ISO instant, and the column holds
     * the database's own clock, as `updatedAt` does. On Postgres a `timestamp` column holds the
     * session's wall time; on MySQL a `datetime` holds the session time zone's; on SQLite, UTC.
     */
    atOrAfter(
        metadata: EntityMetadata,
        propertyName: string,
        mark: string,
        p: (value: unknown) => string,
    ): string {
        const col = this.col(metadata, propertyName);
        const utc = mark
            .replace('T', ' ')
            .replace(/Z$/, '')
            .replace(/\.\d+$/, '');
        if (this.isPostgres) {
            const column = this.columnOf(metadata, propertyName);
            const type = column ? this.queryRunner.connection.driver.normalizeType(column) : '';
            const withZone = /with time zone|timestamptz/.test(type);
            return withZone
                ? `${col} >= CAST(${p(mark)} AS timestamptz)`
                : `${col} >= CAST(CAST(${p(mark)} AS timestamptz) AS timestamp)`;
        }
        if (this.isMysql) {
            return `${col} >= CONVERT_TZ(${p(utc)}, '+00:00', @@session.time_zone)`;
        }
        return `${col} >= ${p(utc)}`;
    }

    withQueryRunner(queryRunner: QueryRunner): BackfillTables {
        return queryRunner === this.queryRunner ? this : new BackfillTables(queryRunner, this.layout);
    }

    /** A Postgres cast, so a parameter in a VALUES list takes the column's type. */
    private cast(metadata: EntityMetadata, propertyName: string): string {
        if (!this.isPostgres) {
            return '';
        }
        const column = this.columnOf(metadata, propertyName);
        if (!column) {
            return '';
        }
        if (column.type === 'simple-json') {
            return '::text';
        }
        const type = this.queryRunner.connection.driver.normalizeType(column);
        const precision = column.precision != null ? `(${column.precision}, ${column.scale ?? 0})` : '';
        return `::${type}${type === 'numeric' || type === 'decimal' ? precision : ''}`;
    }

    /**
     * Updates `properties` of the given rows. Each row has a value for every property. Each batch
     * is one statement that joins the table on a list of the rows: `UPDATE ... FROM (VALUES ...)`
     * on Postgres and SQLite, and a join on a `UNION ALL` of the rows on MySQL and MariaDB, where
     * the forms of a VALUES list differ between the two.
     */
    async update(
        metadata: EntityMetadata,
        properties: string[],
        rows: BackfillUpdateRow[],
        batchSize = 500,
    ): Promise<void> {
        if (!rows.length || !properties.length) {
            return;
        }
        const targets = properties.map(property => this.writeProperty(metadata, property));
        rows = rows.map(row => ({
            id: row.id,
            values: Object.fromEntries(properties.map((p, k) => [targets[k], row.values[p]])),
        }));
        properties = targets;
        for (let offset = 0; offset < rows.length; offset += batchSize) {
            const batch = rows.slice(offset, offset + batchSize);
            const params: unknown[] = [];
            const p = (value: unknown) => this.param(params.push(value) - 1);
            // The row's values, in the order of `names`, as parameters.
            const tuple = (row: BackfillUpdateRow) => [
                `${p(row.id)}${this.cast(metadata, 'id')}`,
                ...properties.map(
                    property =>
                        `${p(this.value(metadata, property, row.values[property]))}${this.cast(metadata, property)}`,
                ),
            ];
            const names = ['id', ...properties.map((_, k) => `c${k}`)].map(name => this.esc(name));
            const sets = properties.map(
                (property, k) => `${this.col(metadata, property)} = v.${names[k + 1]}`,
            );
            await this.queryRunner.query(this.updateQuery(metadata, names, sets, batch.map(tuple)), params);
        }
    }

    private updateQuery(metadata: EntityMetadata, names: string[], sets: string[], tuples: string[][]) {
        const table = this.table(metadata);
        const id = this.col(metadata, 'id');
        if (this.isMysql) {
            const rows = tuples.map((row, i) =>
                i === 0
                    ? `SELECT ${row.map((value, k) => `${value} AS ${names[k]}`).join(', ')}`
                    : `SELECT ${row.join(', ')}`,
            );
            return `UPDATE ${table} x JOIN (${rows.join(' UNION ALL ')}) v ON x.${id} = v.${names[0]}
                    SET ${sets.map(set => `x.${set}`).join(', ')}${this.keepUpdatedAt(metadata, 'x.')}`;
        }
        const values = tuples.map(row => `(${row.join(', ')})`).join(', ');
        if (this.isSqlite) {
            // SQLite names the columns of a VALUES list column1, column2, ...; the CTE renames them.
            return `WITH v(${names.join(', ')}) AS (VALUES ${values})
                    UPDATE ${table} SET ${sets.join(', ')} FROM v WHERE ${table}.${id} = v.${names[0]}`;
        }
        return `UPDATE ${table} AS x SET ${sets.join(', ')}
                FROM (VALUES ${values}) AS v(${names.join(', ')})
                WHERE x.${id} = v.${names[0]}`;
    }

    /**
     * Inserts rows, each with a value for every property. `discriminator` is the value of the
     * discriminator column, for a child entity such as CancellationLine.
     */
    async insert(
        metadata: EntityMetadata,
        properties: string[],
        rows: Array<Record<string, unknown>>,
        discriminator?: string,
        batchSize = 500,
    ): Promise<void> {
        if (!rows.length) {
            return;
        }
        const targets = properties.map(property => this.writeProperty(metadata, property));
        rows = rows.map(row => Object.fromEntries(properties.map((p, k) => [targets[k], row[p]])));
        properties = targets;
        // The database generates an integer ID; a UUID comes from the application, as TypeORM's
        // own inserts do on MySQL and SQLite.
        const uuid = isUuidPrimaryKey(metadata);
        const columns = [
            ...(uuid ? [this.col(metadata, 'id')] : []),
            ...(discriminator ? [this.discriminator(metadata)] : []),
            ...properties.map(property => this.col(metadata, property)),
        ];
        for (let offset = 0; offset < rows.length; offset += batchSize) {
            const batch = rows.slice(offset, offset + batchSize);
            const params: unknown[] = [];
            const p = (value: unknown) => this.param(params.push(value) - 1);
            const tuples = batch.map(
                row =>
                    `(${[
                        ...(uuid ? [`${p(randomUUID())}${this.cast(metadata, 'id')}`] : []),
                        ...(discriminator ? [p(discriminator)] : []),
                        ...properties.map(property => p(this.value(metadata, property, row[property]))),
                    ].join(', ')})`,
            );
            await this.queryRunner.query(
                `INSERT INTO ${this.table(metadata)} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`,
                params,
            );
        }
    }
}

/** Whether an entity's primary key is a UUID (`UuidIdStrategy`). */
export function isUuidPrimaryKey(metadata: Pick<EntityMetadata, 'primaryColumns'>): boolean {
    const [id] = metadata.primaryColumns;
    return !!id && (id.generationStrategy === 'uuid' || ['uuid', 'varchar', String].includes(id.type as any));
}
