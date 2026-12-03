import { ID } from '@vendure/common/lib/shared-types';
import { EntityMetadata, QueryRunner } from 'typeorm';

import { coreEntitiesMap } from '../entity/entities';

// The database side of the v4 order pricing backfill (OSS-1833): table and column names from the
// entity metadata, and batched writes. Postgres updates with `UPDATE ... FROM (VALUES ...)`; the
// other databases use a CASE per column, which is correct but slow (OSS-1834 makes them fast).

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
    readonly order: EntityMetadata;
    readonly line: EntityMetadata;
    readonly shipping: EntityMetadata;
    readonly surcharge: EntityMetadata;
    readonly cancellation: EntityMetadata;
    readonly history: EntityMetadata;
    readonly modification: EntityMetadata;
    readonly modificationLine: EntityMetadata;

    constructor(private queryRunner: QueryRunner) {
        const connection = queryRunner.connection;
        this.isPostgres = connection.options.type === 'postgres';
        this.isMysql = ['mysql', 'mariadb', 'aurora-mysql'].includes(connection.options.type);
        this.isSqlite = ['sqlite', 'sqljs', 'better-sqlite3', 'capacitor', 'cordova', 'expo'].includes(
            connection.options.type,
        );
        const e = coreEntitiesMap;
        this.order = connection.getMetadata(e.Order);
        this.line = connection.getMetadata(e.OrderLine);
        this.shipping = connection.getMetadata(e.ShippingLine);
        this.surcharge = connection.getMetadata(e.Surcharge);
        this.cancellation = connection.getMetadata(e.CancellationLine);
        this.history = connection.getMetadata(e.OrderHistoryEntry);
        this.modification = connection.getMetadata(e.OrderModification);
        this.modificationLine = connection.getMetadata(e.OrderModificationLine);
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
    keepUpdatedAt(metadata: EntityMetadata): string {
        const column = metadata.updateDateColumn;
        if (!this.isMysql || !column) {
            return '';
        }
        const name = this.esc(column.databaseName);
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

    /** The column of a property, or of a relation's join column, e.g. `order` or `orderId`. */
    private columnOf(metadata: EntityMetadata, propertyName: string) {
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
    withQueryRunner(queryRunner: QueryRunner): BackfillTables {
        return queryRunner === this.queryRunner ? this : new BackfillTables(queryRunner);
    }

    /** A Postgres cast, so a parameter in a VALUES list or a CASE takes the column's type. */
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
     * Updates `properties` of the given rows. Each row has a value for every property. Postgres
     * joins a VALUES list on the ID; the others use a CASE per column.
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
        const qr = this.queryRunner;
        const id = this.col(metadata, 'id');
        for (let offset = 0; offset < rows.length; offset += batchSize) {
            const batch = rows.slice(offset, offset + batchSize);
            const params: unknown[] = [];
            const p = (value: unknown) => this.param(params.push(value) - 1);
            if (this.isPostgres) {
                const names = ['id', ...properties.map((_, k) => `c${k}`)];
                const tuples = batch.map(
                    row =>
                        `(${[
                            `${p(row.id)}${this.cast(metadata, 'id')}`,
                            ...properties.map(
                                property =>
                                    `${p(this.value(metadata, property, row.values[property]))}${this.cast(metadata, property)}`,
                            ),
                        ].join(', ')})`,
                );
                const sets = properties.map(
                    (property, k) => `${this.col(metadata, property)} = v.${names[k + 1]}`,
                );
                await qr.query(
                    `UPDATE ${this.table(metadata)} AS x SET ${sets.join(', ')}
                     FROM (VALUES ${tuples.join(', ')}) AS v(${names.join(', ')})
                     WHERE x.${id} = v.id`,
                    params,
                );
            } else {
                const sets = properties.map(property => {
                    const whens = batch
                        .map(
                            row =>
                                `WHEN ${p(row.id)} THEN ${p(this.value(metadata, property, row.values[property]))}`,
                        )
                        .join(' ');
                    return `${this.col(metadata, property)} = CASE ${id} ${whens} END`;
                });
                const ids = batch.map(row => p(row.id)).join(', ');
                await qr.query(
                    `UPDATE ${this.table(metadata)} SET ${sets.join(', ')}${this.keepUpdatedAt(metadata)} WHERE ${id} IN (${ids})`,
                    params,
                );
            }
        }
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
        const columns = [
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
