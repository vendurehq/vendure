import { DataSource, EntityMetadata, QueryRunner, TableColumn } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';

import { coreEntitiesMap } from '../entity/entities';

/**
 * The OrderLine columns of 3.9 that v4 has no property for: the quote that
 * `calculateLinePrices` gave, and the quantity it covers. The backfill reads them, and the
 * constraints migration drops them. Each has the definition of the v4 column in `definedAs`, made
 * nullable.
 */
export const V39_QUOTE_COLUMNS = [
    { name: 'quotedLinePrice', definedAs: 'initialListPrice' },
    { name: 'quotedQuantity', definedAs: 'quantity' },
] as const;

/** The database name of a column that the entity has no property for. */
export function retiredColumnName(dataSource: DataSource, propertyName: string): string {
    return dataSource.namingStrategy.columnName(propertyName, undefined, []);
}

/**
 * A copy of `template` named `propertyName`, nullable and without a default, for a column that
 * the database has but the v4 entity doesn't declare, so that a schema diff keeps it.
 */
export function temporaryColumn(
    metadata: EntityMetadata,
    template: ColumnMetadata,
    propertyName: string,
    databaseName: string,
): ColumnMetadata {
    return Object.assign(Object.create(Object.getPrototypeOf(template)), template, {
        entityMetadata: metadata,
        propertyName,
        propertyPath: propertyName,
        databaseName,
        databasePath: databaseName,
        databaseNameWithoutPrefixes: databaseName,
        isNullable: true,
        default: undefined,
    });
}

/**
 * Runs `fn` with `columns` added to the entity metadata, which is restored afterwards.
 */
export async function withTemporaryColumns<T>(
    columns: Array<{ metadata: EntityMetadata; column: ColumnMetadata }>,
    fn: () => Promise<T>,
): Promise<T> {
    for (const { metadata, column } of columns) {
        metadata.columns.push(column);
    }
    try {
        return await fn();
    } finally {
        for (const { metadata, column } of columns) {
            metadata.columns.splice(metadata.columns.indexOf(column), 1);
        }
    }
}

function lineMetadata(dataSource: DataSource): EntityMetadata {
    return dataSource.getMetadata(coreEntitiesMap.OrderLine);
}

/** The quote columns as v4 column metadata, for the definition of each. */
function quoteColumns(dataSource: DataSource) {
    const metadata = lineMetadata(dataSource);
    return V39_QUOTE_COLUMNS.map(({ name, definedAs }) => {
        const template = metadata.findColumnWithPropertyName(definedAs);
        if (!template) {
            throw new Error(`Could not find the ${metadata.name}.${definedAs} column`);
        }
        return {
            metadata,
            column: temporaryColumn(metadata, template, name, retiredColumnName(dataSource, name)),
        };
    });
}

/** Whether the OrderLine table has the 3.9 quote columns. */
export async function hasV39QuoteColumns(queryRunner: QueryRunner): Promise<boolean> {
    const dataSource = queryRunner.connection;
    return queryRunner.hasColumn(
        lineMetadata(dataSource).tablePath,
        retiredColumnName(dataSource, V39_QUOTE_COLUMNS[0].name),
    );
}

/**
 * Runs `fn` (the schema diff of the v4 migration) with the 3.9 quote columns declared when the
 * database has them, so that the diff keeps them for the backfill.
 */
export async function withV39QuoteColumns<T>(dataSource: DataSource, fn: () => Promise<T>): Promise<T> {
    const queryRunner = dataSource.createQueryRunner();
    try {
        if (!(await hasV39QuoteColumns(queryRunner))) {
            return await fn();
        }
    } finally {
        await queryRunner.release();
    }
    return withTemporaryColumns(quoteColumns(dataSource), fn);
}

/** Drops the 3.9 quote columns that the OrderLine table still has. */
export async function dropV39QuoteColumns(queryRunner: QueryRunner): Promise<void> {
    const tablePath = lineMetadata(queryRunner.connection).tablePath;
    const names: string[] = [];
    for (const { column } of quoteColumns(queryRunner.connection)) {
        if (await queryRunner.hasColumn(tablePath, column.databaseName)) {
            names.push(column.databaseName);
        }
    }
    if (names.length) {
        // One call, so that SQLite rebuilds the table once for both columns
        await queryRunner.dropColumns(tablePath, names);
    }
}

/** Adds the 3.9 quote columns back, empty, where the OrderLine table has none. */
export async function restoreV39QuoteColumns(queryRunner: QueryRunner): Promise<void> {
    const driver = queryRunner.connection.driver;
    const tablePath = lineMetadata(queryRunner.connection).tablePath;
    for (const { column } of quoteColumns(queryRunner.connection)) {
        if (!(await queryRunner.hasColumn(tablePath, column.databaseName))) {
            await queryRunner.addColumn(
                tablePath,
                new TableColumn(TableUtils.createTableColumnOptions(column, driver)),
            );
        }
    }
}
