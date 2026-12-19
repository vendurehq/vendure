import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS } from '@tools/e2e/test-config';
import { ID } from '@vendure/common/lib/shared-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    EntityId,
    EntityIdStrategy,
    mergeConfig,
    PluginCommonModule,
    TransactionalConnection,
    VendureConfig,
    VendurePlugin,
} from '@vendure/core';
import { getV4UpgradeSchemaMigration } from '@vendure/core/dist/migrate';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'fs-extra';
import path from 'path';
import { DataSource, Entity, MigrationInterface, PrimaryColumn, QueryRunner } from 'typeorm';
import { Query } from 'typeorm/driver/Query';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    assertEntityIdColumnsMigrated,
    filterEntityIdColumnStatements,
    findUuidIdColumns,
    prepareEntityIdForeignKeys,
} from '../../src/migration-utils/v4_0_entity_id_foreign_keys';
import { reindexDocument } from '../graphql/admin-definitions';
import { addItemToOrderDocument } from '../graphql/shop-definitions';

import { awaitRunningJobs } from './await-running-jobs';

/**
 * A plugin entity with `@EntityId()` columns without a relation, whose type v4.0 changes too. One
 * of them is part of a composite primary key, like the key of the search index, so the generated
 * migration also drops and re-adds the primary key around it.
 */
@Entity()
class EntityIdTestItem {
    @EntityId({ primary: true })
    productVariantId: ID;

    @PrimaryColumn()
    code: string;

    @EntityId({ nullable: true })
    otherVariantId: ID | null;
}

@VendurePlugin({ imports: [PluginCommonModule], entities: [EntityIdTestItem] })
class EntityIdTestPlugin {}

interface EntityIdMigrationSuiteOptions {
    entityIdStrategy: EntityIdStrategy<any>;
    /** An id which no row has, of the type the strategy uses. */
    missingId: string | number;
    entityPrefix?: string;
}

/** The tables of the DefaultSearchPlugin index */
const SEARCH_INDEX_TABLES = ['search_item', 'search_item_facet', 'search_item_collection', 'search_price'];

/** The options for `server.init()` of {@link entityIdMigrationSuite}. */
export const entityIdMigrationInitOptions = {
    initialData,
    customerCount: 1,
    productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-minimal.csv'),
};

/**
 * The config for {@link entityIdMigrationSuite}. `testConfig()`, `createTestEnvironment()` and
 * `server.init()` must be called from the spec file itself, whose path determines the port and the
 * cached test database.
 */
export function entityIdMigrationConfig(
    baseConfig: Required<VendureConfig>,
    options: EntityIdMigrationSuiteOptions,
): Required<VendureConfig> {
    return mergeConfig(baseConfig, {
        entityOptions: { entityIdStrategy: options.entityIdStrategy },
        dbConnectionOptions: { entityPrefix: options.entityPrefix ?? '' } as any,
        plugins: [
            DefaultSearchPlugin.init({ bufferUpdates: false }),
            DefaultJobQueuePlugin,
            EntityIdTestPlugin,
        ],
    });
}

/**
 * #2318: tests the v4.0 entity id migration as the upgrade runs it, on a database rolled back to the
 * pre-v4 schema of the columns it touches and holding rows which refer to deleted rows: generate
 * the schema migration of the upgrade, which leaves out the statements that would delete the data
 * of the converted columns, call the helper as the `1-prepare` migration does, then run the schema
 * migration. Run with both id strategies.
 *
 * The schema migration is written by the generator of `vendure migrate upgrade run`
 * (`getV4UpgradeSchemaMigration()`), so this works on every driver the e2e suite runs on.
 */
export function entityIdMigrationSuite(
    { server, adminClient, shopClient }: ReturnType<typeof createTestEnvironment>,
    options: EntityIdMigrationSuiteOptions,
) {
    const prefix = options.entityPrefix ?? '';
    const isUuid = options.entityIdStrategy.primaryKeyType === 'uuid';
    const table = (name: string) => prefix + name;
    /** The columns whose type the helper converts, where the database has a native uuid type. */
    const columnsToConvert = [
        { table: 'entity_id_test_item', column: 'productVariantId', nullable: false },
        { table: 'entity_id_test_item', column: 'otherVariantId', nullable: true },
        { table: 'order', column: 'taxZoneId', nullable: true },
    ];
    let rawConnection: DataSource;
    let queryRunner: QueryRunner;
    let esc: (name: string) => string;
    let typesChange: boolean;
    let generated: Query[];
    let schemaMigrationFile: string;
    let schemaMigrationStatements: string[];
    let validOrderId: string | number;
    let validTaxZoneId: string | number;
    let orphanedOrderId: string | number;
    let searchIndexCounts: number[];
    let testItems: EntityIdTestItem[];

    const count = async (name: string, where = '1 = 1') =>
        Number(
            (
                await queryRunner.query(
                    `SELECT COUNT(*) AS ${esc('c')} FROM ${esc(table(name))} WHERE ${where}`,
                )
            )[0].c,
        );
    const orderTaxZoneId = async (id: string | number) =>
        (
            await queryRunner.query(
                `SELECT ${esc('taxZoneId')} AS ${esc('z')} FROM ${esc(table('order'))} WHERE ${esc('id')} = '${id}'`,
            )
        )[0].z;
    const loadTestItems = async () =>
        (await rawConnection.getRepository(EntityIdTestItem).find())
            .map(i => ({ ...i, productVariantId: String(i.productVariantId) }))
            .sort((a, b) => a.productVariantId.localeCompare(b.productVariantId));

    /**
     * The statements the upgrade guide names as deleting the data of the converted columns: those
     * which drop and re-add a converted column, and the primary key changes around one which is
     * part of the key. The generator must leave out exactly these.
     */
    function isDeletedByGuide(query: string): boolean {
        if (!typesChange) {
            return false;
        }
        return columnsToConvert.some(({ table: t, column }) => {
            if (!query.startsWith(`ALTER TABLE ${esc(table(t))} `)) {
                return false;
            }
            const rest = query.slice(`ALTER TABLE ${esc(table(t))} `.length);
            return (
                rest.startsWith(`DROP COLUMN ${esc(column)}`) ||
                rest.startsWith(`ADD ${esc(column)} `) ||
                /^DROP CONSTRAINT "PK_|^DROP PRIMARY KEY|PRIMARY KEY \(/.test(rest)
            );
        });
    }

    /**
     * SQLite changes a table's foreign keys by re-creating the table, which fails while other
     * tables' foreign keys to it are enforced. TypeORM turns them off for schema sync in the same way.
     */
    async function withSqliteForeignKeysOff(work: () => Promise<void>) {
        const isSqlite = ['sqlite', 'sqljs', 'better-sqlite3'].includes(rawConnection.options.type);
        if (isSqlite) {
            await queryRunner.query('PRAGMA foreign_keys = OFF');
        }
        try {
            await work();
        } finally {
            if (isSqlite) {
                await queryRunner.query('PRAGMA foreign_keys = ON');
            }
        }
    }

    /** Drops the v4 foreign key on the column, and its index, as the v3 schema had neither. */
    async function dropForeignKeyAndIndex(tableName: string, column: string) {
        const t = await queryRunner.getTable(table(tableName));
        const fk = t?.foreignKeys.find(f => f.columnNames.length === 1 && f.columnNames[0] === column);
        if (fk) {
            await queryRunner.dropForeignKey(table(tableName), fk);
        }
        const t2 = await queryRunner.getTable(table(tableName));
        const indices =
            t2?.indices.filter(i => i.columnNames.length === 1 && i.columnNames[0] === column) ?? [];
        for (const index of indices) {
            await queryRunner.dropIndex(table(tableName), index);
        }
    }

    /** Gives the column the type v3 gave it under the UUID strategy, where that differs. */
    async function revertToVarchar(tableName: string, column: string, nullable: boolean) {
        if (rawConnection.options.type === 'postgres') {
            await queryRunner.query(
                `ALTER TABLE ${esc(table(tableName))} ALTER COLUMN ${esc(column)} TYPE character varying`,
            );
        } else {
            await queryRunner.query(
                `ALTER TABLE ${esc(table(tableName))} MODIFY ${esc(column)} varchar(255) ${nullable ? 'NULL' : 'NOT NULL'}`,
            );
        }
    }

    describe(`v4.0 entity id migration (${options.entityIdStrategy.primaryKeyType} ids)`, () => {
        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            await adminClient.query(reindexDocument);
            await awaitRunningJobs(adminClient);
            rawConnection = server.app.get(TransactionalConnection).rawConnection;
            queryRunner = rawConnection.createQueryRunner();
            esc = (name: string) => rawConnection.driver.escape(name);
            typesChange = isUuid && rawConnection.driver.normalizeType({ type: 'uuid' }) === 'uuid';

            // Two active Orders, whose taxZoneId order pricing sets.
            const variantIds: Array<{ id: string }> = await queryRunner.query(
                `SELECT ${esc('id')} AS ${esc('id')} FROM ${esc(table('product_variant'))} ORDER BY ${esc('id')}`,
            );
            const orderIds: Array<string | number> = [];
            for (const variant of variantIds.slice(0, 2)) {
                await shopClient.asAnonymousUser();
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: String(variant.id),
                    quantity: 1,
                });
                orderIds.push((addItemToOrder as any).id);
            }
            [validOrderId, orphanedOrderId] = orderIds;
            validTaxZoneId = await orderTaxZoneId(validOrderId);
            searchIndexCounts = await Promise.all(SEARCH_INDEX_TABLES.map(name => count(name)));
            // Two rows with the same `code`: dropping `productVariantId` from the primary key without
            // dropping the column would make them duplicates.
            const [v1, v2] = variantIds;
            await rawConnection.getRepository(EntityIdTestItem).save([
                { productVariantId: v1.id, code: 'a', otherVariantId: v2.id },
                { productVariantId: v2.id, code: 'a', otherVariantId: null },
            ]);
            testItems = await loadTestItems();

            // Roll the schema back to v3.x for the columns this change touches.
            await withSqliteForeignKeysOff(async () => {
                await dropForeignKeyAndIndex('order', 'taxZoneId');
            });
            if (typesChange) {
                for (const { table: t, column, nullable } of columnsToConvert) {
                    await revertToVarchar(t, column, nullable);
                }
            }

            // Rows referring to deleted rows, which v3 allowed.
            await queryRunner.query(
                `UPDATE ${esc(table('order'))} SET ${esc('taxZoneId')} = '${options.missingId}' WHERE ${esc('id')} = '${orphanedOrderId}'`,
            );
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await server.destroy();
        });

        // #2318 — the migration generated against the rolled-back database adds the foreign keys
        it('the migration generated against the v3 schema adds the foreign keys', async () => {
            generated = (await rawConnection.driver.createSchemaBuilder().log()).upQueries;
            const sql = generated.map(q => q.query).join('\n');
            const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const foreignKey = (column: string, references: string) =>
                new RegExp(
                    `FOREIGN KEY \\(${escapeRegExp(esc(column))}\\) REFERENCES ${escapeRegExp(esc(table(references)))}`,
                );
            expect(sql).toMatch(foreignKey('taxZoneId', 'zone'));
            // The search index keeps varchar ids, so it is not part of the migration
            expect(SEARCH_INDEX_TABLES.filter(name => sql.includes(esc(table(name))))).toEqual([]);
            // PostgreSQL, and the MariaDB versions the e2e suite runs on (10.7+), have a native uuid type
            if (isUuid && ['postgres', 'mariadb'].includes(rawConnection.options.type)) {
                expect(typesChange).toBe(true);
            }
            if (typesChange) {
                // What the guide says to delete: these statements would delete the columns' data
                // A drop and an add per column, and for the column in the composite primary key also
                // the key changes around it: dropped, re-created without it, then dropped and
                // re-created with it.
                expect(generated.filter(q => isDeletedByGuide(q.query)).map(q => q.query)).toHaveLength(
                    columnsToConvert.length * 2 + 4,
                );
            }
        });

        // The generator of the upgrade leaves out the statements which would delete the converted data
        it('the schema migration of the upgrade leaves out the drop and re-add of the converted columns', async () => {
            const filtered = filterEntityIdColumnStatements(
                generated,
                q => q.query,
                await findUuidIdColumns(queryRunner),
            );
            expect(filtered.removed.map(q => q.query)).toEqual(
                generated.filter(q => isDeletedByGuide(q.query)).map(q => q.query),
            );
            expect(filtered.unmatched).toEqual([]);

            const dir = path.join(
                __dirname,
                '..',
                '__data__',
                `entity-id-migration-${process.env.DB ?? 'sqljs'}-${options.entityIdStrategy.primaryKeyType}`,
            );
            await fs.remove(dir);
            schemaMigrationFile = path.join(dir, '1700000000002-v4-upgrade-2-schema.ts');
            // Without the v3 Channels, no 1-prepare migration converts the columns, so the statements stay
            const withoutChannels = await getV4UpgradeSchemaMigration(rawConnection, {
                file: schemaMigrationFile,
                v4Upgrade: {},
            });
            expect(filtered.removed.filter(q => !withoutChannels.content.includes(q.query))).toEqual([]);
            // The upgrade of a v3 database, which has the v3 `channel` table until its last migration
            await queryRunner.query(`CREATE TABLE ${esc(table('channel'))} (${esc('id')} integer)`);
            let migration: Awaited<ReturnType<typeof getV4UpgradeSchemaMigration>>;
            try {
                migration = await getV4UpgradeSchemaMigration(rawConnection, {
                    file: schemaMigrationFile,
                    v4Upgrade: {},
                });
            } finally {
                await queryRunner.query(`DROP TABLE ${esc(table('channel'))}`);
            }
            await fs.outputFile(schemaMigrationFile, migration.content);
            schemaMigrationStatements = migration.statements;

            expect(filtered.removed.filter(q => migration.content.includes(q.query))).toEqual([]);
            expect(migration.content).not.toContain('VENDURE_UPGRADE_CHECK');
            if (typesChange) {
                expect(migration.content).toMatch(/FOREIGN KEY/);
                expect(migration.content).not.toMatch(/DROP COLUMN/);
            }
        });

        // #2318 — synchronize would fail on the new foreign keys, or delete the data of the converted columns
        it('assertEntityIdColumnsMigrated() throws until the migration has run', async () => {
            await expect(assertEntityIdColumnsMigrated(queryRunner)).rejects.toThrow(
                typesChange ? /must be converted to uuid/ : /refer to a deleted zone/,
            );
        });

        // #2318 — the helper converts the column types and removes references to deleted rows
        it('prepareEntityIdForeignKeys() converts the columns and removes references to deleted rows', async () => {
            const result = await prepareEntityIdForeignKeys(queryRunner);
            expect(result.clearedOrderTaxZones).toBe(1);
            expect(result.convertedColumns.sort()).toEqual(
                typesChange ? columnsToConvert.map(c => `${table(c.table)}.${c.column}`).sort() : [],
            );

            expect(await orderTaxZoneId(orphanedOrderId)).toBeNull();
            expect(String(await orderTaxZoneId(validOrderId))).toBe(String(validTaxZoneId));
            expect(await loadTestItems()).toEqual(testItems);
            await expect(assertEntityIdColumnsMigrated(queryRunner)).resolves.toBeUndefined();
        });

        // #2318 — the schema migration of the upgrade runs, keeps the data and leaves no further diff
        it('the schema migration of the upgrade runs and leaves no further diff', async () => {
            expect(schemaMigrationStatements.length).toBeGreaterThan(0);
            const module = await import(schemaMigrationFile);
            const MigrationClass = Object.values(module)[0] as new () => MigrationInterface;
            await withSqliteForeignKeysOff(async () => {
                await new MigrationClass().up(queryRunner);
            });
            await fs.remove(path.dirname(schemaMigrationFile));
            expect(String(await orderTaxZoneId(validOrderId))).toBe(String(validTaxZoneId));
            const after = await rawConnection.driver.createSchemaBuilder().log();
            expect(after.upQueries.map(q => q.query)).toEqual([]);
            expect(await Promise.all(SEARCH_INDEX_TABLES.map(name => count(name)))).toEqual(
                searchIndexCounts,
            );
            expect(await loadTestItems()).toEqual(testItems);
        });

        // #2318 — order.taxZoneId is set to NULL when its Zone is deleted
        it('sets order.taxZoneId to NULL when the Zone is deleted', async () => {
            const zone = await rawConnection.getRepository('Zone').save({ name: 'Temporary zone' });
            await rawConnection.getRepository('Order').update(validOrderId, { taxZoneId: zone.id });
            await rawConnection.getRepository('Zone').delete(zone.id);
            expect(await orderTaxZoneId(validOrderId)).toBeNull();
        });

        // #2318 — the helper can be run again
        it('is a no-op when run again', async () => {
            await expect(prepareEntityIdForeignKeys(queryRunner)).resolves.toEqual({
                convertedColumns: [],
                clearedOrderTaxZones: 0,
            });
        });
    });
}
