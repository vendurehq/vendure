import { chunk } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { QueryRunner } from 'typeorm';
import { RelationMetadata } from 'typeorm/metadata/RelationMetadata';

import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';

import { MigrationSql } from './migration-sql';
import { findTableReferences, lastSegment } from './table-references';

/**
 * The entities whose Store-scoped custom field values move from their Channel rows to a Store
 * table. The rows hold values only: the entity's owner decides where it can be read.
 */
const VALUE_TABLES = [
    { entity: 'Facet', table: 'facet_store', legacyTable: 'facet_channels_channel', idColumn: 'facetId' },
    {
        entity: 'FacetValue',
        table: 'facet_value_store',
        legacyTable: 'facet_value_channels_channel',
        idColumn: 'facetValueId',
    },
    { entity: 'Asset', table: 'asset_store', legacyTable: 'asset_channels_channel', idColumn: 'assetId' },
    {
        entity: 'ProductOptionGroup',
        table: 'product_option_group_store',
        legacyTable: 'product_option_group_channels_channel',
        idColumn: 'productOptionGroupId',
    },
    {
        entity: 'ProductOption',
        table: 'product_option_store',
        legacyTable: 'product_option_channels_channel',
        idColumn: 'productOptionId',
    },
] as const;

/**
 * @description
 * The entities whose Store-scoped custom field values the `storeCustomFieldValues` step of
 * {@link migrateChannelsFromV3} copies.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type StoreCustomFieldValuesEntity = (typeof VALUE_TABLES)[number]['entity'];

/**
 * @description
 * The result of the `storeCustomFieldValues` step of {@link migrateChannelsFromV3} for one entity.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface StoreCustomFieldValuesTableResult {
    /** The number of rows written to the Store table. */
    copied: number;
    /**
     * The number of Channel rows which were not copied because their Channel has no Store, such as
     * the Channel of a Seller.
     */
    skipped: number;
    /** The number of rows written to the tables of Store-scoped list relation custom fields. */
    relationRows: number;
}

/**
 * @description
 * The result of the `storeCustomFieldValues` step of {@link migrateChannelsFromV3}, by entity. An
 * entity whose Channel table holds no Store-scoped custom field is missing, as every entity is for
 * a v3 database.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type StoreCustomFieldValuesMigrationResult = Partial<
    Record<StoreCustomFieldValuesEntity, StoreCustomFieldValuesTableResult>
>;

/** The columns of the Store and Channel tables which are not custom field values. */
const KEY_COLUMNS = new Set(['storeId', 'channelId', ...VALUE_TABLES.map(t => t.idColumn)]);

/**
 * Copies the Store-scoped custom field values of Facets, FacetValues, Assets, ProductOptionGroups
 * and ProductOptions from their Channel rows to their Store tables. A step of
 * {@link migrateChannelsFromV3}.
 *
 * Store-scoped custom fields are new in 4.0, so only databases created by a 4.0 pre-release have
 * values on the Channel rows, such as the columns of `facet_channels_channel`. In 4.0 they are
 * columns of a Store table, such as `facet_store`, with one row for each Store in which a value was
 * written. The rows hold values only: the entity's owner decides where it can be read, and a Store
 * without a row reads the default values. Each Channel has a Store with the Channel's id, so every
 * row keeps its ids. A v3 database has no such column: nothing is copied.
 *
 * It copies the custom field columns which both tables have, and the rows of the tables of
 * Store-scoped list relation custom fields. Rows of a Channel without a Store are skipped. It runs
 * after `migrateChannelsToStores()`, which creates the Stores. It copies only the rows which are not
 * in the Store table yet, with the rows of their list relation fields, so it can be run again: the
 * values which the new server wrote are kept.
 *
 * The tables of list relation fields are found from the entity metadata of the connection, so the
 * connection must have the custom fields of the 4.0 configuration.
 *
 * @internal
 */
export async function migrateStoreCustomFieldValues(
    queryRunner: QueryRunner,
): Promise<StoreCustomFieldValuesMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    const result: StoreCustomFieldValuesMigrationResult = {};
    if (!(await sql.hasTable('store'))) {
        return result;
    }
    for (const config of VALUE_TABLES) {
        if (!(await sql.hasTable(config.legacyTable)) || !(await sql.hasTable(config.table))) {
            continue;
        }
        const legacyColumns = new Set(await sql.columns(config.legacyTable));
        const shared = (await sql.columns(config.table)).filter(
            name => !KEY_COLUMNS.has(name) && legacyColumns.has(name),
        );
        const relations = await listRelationTables(sql, config);
        if (!shared.length && !relations.length) {
            continue;
        }
        result[config.entity] = await copyValues(sql, config, shared, relations);
    }
    return result;
}

type ValueTable = (typeof VALUE_TABLES)[number];

interface RelationTable {
    table: string;
    legacyTable: string;
    /** The column of the entity id, then the Store id, then the related entity id */
    columns: string[];
    legacyColumns: string[];
}

async function copyValues(
    sql: MigrationSql,
    config: ValueTable,
    shared: string[],
    relations: RelationTable[],
): Promise<StoreCustomFieldValuesTableResult> {
    const { esc, tbl } = sql;
    const id = esc(config.idColumn);
    const hasStore = `EXISTS (SELECT 1 FROM ${tbl('store')} s WHERE s.${esc('id')} = l.${esc('channelId')})`;
    const missing = `FROM ${tbl(config.legacyTable)} l
         WHERE ${hasStore}
         AND NOT EXISTS (
             SELECT 1 FROM ${tbl(config.table)} t
             WHERE t.${id} = l.${id} AND t.${esc('storeId')} = l.${esc('channelId')}
         )`;
    // The rows of list relation fields are copied only with their value row, so that a list which
    // a v4 server emptied stays empty when this runs again
    const copiedIds = new Map<string, { channelId: string | number; entityIds: Array<string | number> }>();
    if (relations.length) {
        const rows = await sql.rows<{ entityId: string | number; channelId: string | number }>(
            `SELECT l.${id} AS ${esc('entityId')}, l.${esc('channelId')} AS ${esc('channelId')} ${missing}`,
        );
        for (const row of rows) {
            const copies = copiedIds.get(String(row.channelId)) ?? {
                channelId: row.channelId,
                entityIds: [],
            };
            copies.entityIds.push(row.entityId);
            copiedIds.set(String(row.channelId), copies);
        }
    }
    const insertColumns = [config.idColumn, 'storeId', ...shared].map(esc).join(', ');
    const selectColumns = [`l.${id}`, `l.${esc('channelId')}`, ...shared.map(c => `l.${esc(c)}`)].join(', ');
    const copied = await sql.run(
        `INSERT INTO ${tbl(config.table)} (${insertColumns}) SELECT ${selectColumns} ${missing}`,
    );
    let relationRows = 0;
    for (const relation of relations) {
        for (const { channelId, entityIds } of copiedIds.values()) {
            relationRows += await copyRelationRows(sql, relation, channelId, entityIds);
        }
    }
    const [{ count }] = await sql.rows<{ count: string | number }>(
        `SELECT COUNT(*) AS ${esc('count')} FROM ${tbl(config.legacyTable)} l WHERE NOT ${hasStore}`,
    );
    return { copied, skipped: Number(count), relationRows };
}

/** Copies the rows of a list relation field of the entities whose value rows were just copied. */
async function copyRelationRows(
    sql: MigrationSql,
    relation: RelationTable,
    channelId: string | number,
    entityIds: Array<string | number>,
): Promise<number> {
    const { esc, tbl } = sql;
    const [legacyEntityId, legacyChannelId] = relation.legacyColumns.map(esc);
    let copied = 0;
    for (const idChunk of chunk(entityIds, IN_LIST_CHUNK_SIZE)) {
        copied += await sql.run(
            `INSERT INTO ${tbl(relation.table)} (${relation.columns.map(esc).join(', ')})
             SELECT ${relation.legacyColumns.map(c => `l.${esc(c)}`).join(', ')} FROM ${tbl(relation.legacyTable)} l
             WHERE l.${legacyChannelId} = :channelId AND l.${legacyEntityId} IN (:...entityIds)`,
            { channelId, entityIds: idChunk },
        );
    }
    return copied;
}

/**
 * The tables of the list relation custom fields of the Store table, and of the v3 table, which
 * TypeORM named from the v3 table's name. Both must exist.
 */
async function listRelationTables(sql: MigrationSql, config: ValueTable): Promise<RelationTable[]> {
    const connection = sql.queryRunner.connection;
    const metadata = connection.entityMetadatas.find(m => m.tableNameWithoutPrefix === config.table);
    if (!metadata) {
        return [];
    }
    const naming = connection.namingStrategy;
    const tables: RelationTable[] = [];
    for (const relation of metadata.manyToManyRelations) {
        const junction = relation.junctionEntityMetadata;
        if (!junction) {
            continue;
        }
        const legacyTable = legacyJunctionName(sql, config, relation);
        const owner = (name: string) =>
            junction.ownerColumns.find(c => c.referencedColumn?.propertyName === name);
        const entityColumn = owner(config.idColumn);
        const storeColumn = owner('storeId');
        const inverseColumn = junction.inverseColumns[0];
        if (
            !entityColumn ||
            !storeColumn ||
            !inverseColumn ||
            junction.inverseColumns.length !== 1 ||
            !(await sql.hasTable(junction.tableNameWithoutPrefix)) ||
            !(await sql.hasTable(legacyTable))
        ) {
            continue;
        }
        tables.push({
            table: junction.tableNameWithoutPrefix,
            legacyTable,
            columns: [entityColumn.databaseName, storeColumn.databaseName, inverseColumn.databaseName],
            legacyColumns: [
                naming.joinTableColumnName(config.legacyTable, config.idColumn, config.idColumn),
                naming.joinTableColumnName(config.legacyTable, 'channelId', 'channelId'),
                inverseColumn.databaseName,
            ],
        });
    }
    return tables;
}

/** The name TypeORM gave the field's table on the v3 table, as `JoinTable()` names it. */
function legacyJunctionName(sql: MigrationSql, config: ValueTable, relation: RelationMetadata): string {
    return sql.queryRunner.connection.namingStrategy.joinTableName(
        config.legacyTable,
        relation.inverseEntityMetadata.tableNameWithoutPrefix,
        relation.propertyPath,
        relation.inverseRelation?.propertyName ?? '',
    );
}

/**
 * @description
 * The result of the `storeCustomFieldValues` step of {@link removeLegacyChannelTables}.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface LegacyStoreCustomFieldValueTablesRemovalResult {
    /** What the last copy of the Store-scoped custom field values copied. */
    values: StoreCustomFieldValuesMigrationResult;
    /** The v3 tables which were dropped, with those of their list relation custom fields. */
    droppedTables: string[];
}

/**
 * Drops the Channel tables of Facets, FacetValues, Assets, ProductOptionGroups and ProductOptions,
 * such as `facet_channels_channel`, with the tables of their list relation custom fields. It first
 * runs {@link migrateStoreCustomFieldValues} again, which copies the values of a database created by
 * a 4.0 pre-release. A step of {@link removeLegacyChannelTables}.
 *
 * @internal
 */
export async function removeLegacyStoreCustomFieldValueTables(
    queryRunner: QueryRunner,
): Promise<LegacyStoreCustomFieldValueTablesRemovalResult> {
    const values = await migrateStoreCustomFieldValues(queryRunner);
    const sql = new MigrationSql(queryRunner);
    const droppedTables: string[] = [];
    for (const config of VALUE_TABLES) {
        if (!(await sql.hasTable(config.legacyTable))) {
            continue;
        }
        // The tables of its list relation fields, which JoinTable() named after it: those of the
        // fields in the configuration, and any other which references it
        const known = (await listRelationTables(sql, config)).map(t => t.legacyTable);
        const prefix = queryRunner.connection.options.entityPrefix ?? '';
        const referencing = (await findTableReferences(sql, [config.legacyTable]))
            .map(reference => lastSegment(reference.table).slice(prefix.length))
            .filter(name => name.startsWith(`${config.legacyTable}_`));
        const relationTables: string[] = [];
        for (const name of unique([...known, ...referencing])) {
            if (await sql.hasTable(name)) {
                relationTables.push(name);
            }
        }
        for (const table of [...relationTables, config.legacyTable]) {
            await queryRunner.dropTable(sql.qualified(table));
            droppedTables.push(table);
        }
    }
    return { values, droppedTables };
}
