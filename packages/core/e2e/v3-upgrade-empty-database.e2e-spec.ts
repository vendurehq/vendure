import { testConfig } from '@tools/e2e/test-config';
import { V3_FIXTURE_BUILD_TIMEOUT_MS, V3_FIXTURE_CUSTOM_FIELDS } from '@tools/e2e/v3-fixtures';
import { V4UpgradeDecisions } from '@vendure/common/lib/upgrade-steps';
import {
    Administrator,
    CustomerPool,
    DeepPartial,
    ID,
    mergeConfig,
    PluginCommonModule,
    PoolScoped,
    PoolScopedColumns,
    Store,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import {
    verifyV4Upgrade,
    writeMigrationFiles,
    writeV4UpgradeFinishMigration,
} from '@vendure/core/dist/migrate';
import { migrateOwnedEntity } from '@vendure/core/upgrade';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'fs-extra';
import path from 'path';
import { Column, DataSource, Entity, QueryRunner } from 'typeorm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { TestOwnedThing, TestOwnerColumnsPlugin } from './fixtures/test-plugins/owner-columns-test-plugin';
import { TestStoreAwarePlugin } from './fixtures/test-plugins/store-aware-test-plugin';
import { setUpOrderPricingUpgradeTests } from './utils/order-pricing-upgrade-utils';
import { OpenedV3Fixture, openV3Fixture } from './utils/v3-fixture-database';

@PoolScopedColumns()
@Entity()
class TestPoolThing extends VendureEntity implements PoolScoped {
    constructor(input?: DeepPartial<TestPoolThing>) {
        super(input);
    }

    poolId: ID;
    pool?: CustomerPool;

    @Column() name: string;
}

@VendurePlugin({ imports: [PluginCommonModule], entities: [TestPoolThing] })
class TestPoolThingPlugin {}

// The fixture has one v3 plugin entity with Channels, so an entity of each shape takes its join table
const channelJoinTable = 'supplier_channels_channel';
const entities: V4UpgradeDecisions['entities'] = {
    TestBrand: { shape: 'StoreAware', channelJoinTable },
    TestStoreTicket: { shape: 'StoreRecord', channelJoinTable },
    TestOwnedThing: { shape: 'Owned', channelJoinTable },
    TestPoolThing: { shape: 'PoolScoped', channelJoinTable },
};

/**
 * The upgrade migrations that were generated from a v3 store, on a database that has the v3 schema
 * and no rows. That is what the migrations of a project meet on a new database, when its first
 * migration is a baseline of the v3 schema. Vendure Cloud and CI run the migrations of a project
 * this way.
 */
describe('Upgrade migrations on an empty v3 database', () => {
    const config = mergeConfig(testConfig(), {
        customFields: V3_FIXTURE_CUSTOM_FIELDS,
        plugins: [TestStoreAwarePlugin, TestOwnerColumnsPlugin, TestPoolThingPlugin],
    });
    const { ds, migrationsDir, runMigrations } = setUpOrderPricingUpgradeTests(
        'v3-upgrade-empty-database',
        config,
    );
    /** The migration files, generated from the v3 store with all its rows. */
    let files: string[];
    let rollingFiles: string[];
    let opened: OpenedV3Fixture | undefined;

    async function open(name: string): Promise<DataSource> {
        opened = await openV3Fixture('3.8', ds(), { name: `v3_empty_${name}`, sqliteDir: migrationsDir });
        return opened.source;
    }

    async function withRunner<T>(source: DataSource, fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
        const queryRunner = source.createQueryRunner();
        await queryRunner.beforeMigration();
        try {
            return await fn(queryRunner);
        } finally {
            await queryRunner.afterMigration();
            await queryRunner.release();
        }
    }

    const databaseTypeOf = (source: DataSource) => source.options.type as string;

    async function tablesOf(source: DataSource, queryRunner: QueryRunner): Promise<string[]> {
        const rows: Array<{ name: string }> = await queryRunner.query(
            {
                postgres: `SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`,
                mysql: `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`,
                mariadb: `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`,
            }[databaseTypeOf(source)] ??
                `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        );
        return rows.map(row => row.name).filter(name => !['migrations', 'typeorm_metadata'].includes(name));
    }

    /** Deletes every row, except those of the tables which TypeORM writes itself. */
    async function deleteAllRows(source: DataSource) {
        const isMysql = ['mysql', 'mariadb'].includes(databaseTypeOf(source));
        await withRunner(source, async queryRunner => {
            const tables = (await tablesOf(source, queryRunner)).map(name => source.driver.escape(name));
            if (databaseTypeOf(source) === 'postgres') {
                await queryRunner.query(`TRUNCATE ${tables.join(', ')}`);
                return;
            }
            if (isMysql) {
                await queryRunner.query('SET FOREIGN_KEY_CHECKS = 0');
            }
            for (const table of tables) {
                await queryRunner.query(`DELETE FROM ${table}`);
            }
            if (isMysql) {
                await queryRunner.query('SET FOREIGN_KEY_CHECKS = 1');
            }
        });
    }

    async function generate(source: DataSource, name: string, rolling: boolean): Promise<string[]> {
        const dir = path.join(migrationsDir, name);
        await writeMigrationFiles(source, {
            name: 'v4-upgrade',
            outputDir: dir,
            v4Upgrade: { rolling, entities },
        });
        return (await fs.readdir(dir)).sort().map(file => path.join(dir, file));
    }

    const verify = (source: DataSource) => verifyV4Upgrade(source, { v4Upgrade: { entities } });

    const upgraded = {
        schemaChanges: [],
        deferredSchemaChanges: [],
        dataMigrations: [],
        timestampColumns: 0,
        counts: { stores: 0, markets: 0, salesChannels: 0, sellerListings: 0, ordersByStore: {} },
    };

    async function hasTable(source: DataSource, name: string) {
        return withRunner(source, queryRunner => queryRunner.hasTable(name));
    }

    /** Runs a statement with the foreign keys off. */
    async function execute(source: DataSource, sql: string) {
        await withRunner(source, async queryRunner => {
            // On SQLite, beforeMigration() turned them off
            const isMysql = ['mysql', 'mariadb'].includes(databaseTypeOf(source));
            const isPostgres = databaseTypeOf(source) === 'postgres';
            const [off, on] = isMysql
                ? ['SET FOREIGN_KEY_CHECKS = 0', 'SET FOREIGN_KEY_CHECKS = 1']
                : isPostgres
                  ? ['SET session_replication_role = replica', 'SET session_replication_role = origin']
                  : [];
            for (const statement of [off, sql, on]) {
                if (statement) {
                    await queryRunner.query(statement);
                }
            }
        });
    }

    /** Starts a v4 server on the database, and returns the codes of its Stores. */
    async function startServer(source: DataSource): Promise<string[]> {
        // SQL.js holds the database in memory, so the server gets it through its file
        const isSqljs = databaseTypeOf(source) === 'sqljs';
        const file = path.join(migrationsDir, 'server.sqlite');
        if (isSqljs) {
            await source.sqljsManager.saveDatabase(file);
        }
        const { server } = createTestEnvironment(
            mergeConfig(config, {
                apiOptions: { port: 0 },
                dbConnectionOptions: {
                    ...source.options,
                    entities: [],
                    subscribers: [],
                    ...(isSqljs ? { location: file, autoSave: true } : {}),
                } as any,
            }),
        );
        await server.bootstrap();
        try {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            expect(await connection.getRepository(Administrator).count()).toBe(1);
            return (await connection.getRepository(Store).find()).map(store => store.code);
        } finally {
            await server.destroy();
            if (isSqljs) {
                await source.sqljsManager.loadDatabase(file);
            }
        }
    }

    beforeAll(async () => {
        const source = await open('source');
        files = await generate(source, 'upgrade', false);
        rollingFiles = await generate(source, 'rolling', true);
        await opened?.close();
        opened = undefined;
    }, V3_FIXTURE_BUILD_TIMEOUT_MS);

    afterEach(async () => {
        await opened?.close();
        opened = undefined;
    });

    it(
        'runs them, and leaves the v4 schema, on which the server starts',
        async () => {
            const source = await open('upgrade');
            await deleteAllRows(source);

            expect(await runMigrations(files, source)).toHaveLength(files.length);

            expect(await verify(source)).toMatchObject(upgraded);
            expect(await hasTable(source, 'channel')).toBe(false);
            expect(await startServer(source)).toEqual(['default-store']);
        },
        V3_FIXTURE_BUILD_TIMEOUT_MS,
    );

    it(
        'runs those of a rolling deployment, and the finish migration after a v4 server wrote data',
        async () => {
            const source = await open('rolling');
            await deleteAllRows(source);

            expect(await runMigrations(rollingFiles, source)).toHaveLength(rollingFiles.length);

            expect(await verify(source)).toMatchObject(upgraded);
            expect(await startServer(source)).toEqual(['default-store']);
            const finish = await writeV4UpgradeFinishMigration(source, {
                name: 'v4-upgrade-finish',
                outputDir: path.join(migrationsDir, 'finish'),
                v4Upgrade: { entities },
            });
            expect(await runMigrations([finish as string], source)).toHaveLength(1);
            expect(await verify(source)).toMatchObject({
                ...upgraded,
                counts: { ...upgraded.counts, stores: 1, markets: 1, salesChannels: 1 },
            });
            expect(await hasTable(source, 'channel')).toBe(false);
        },
        V3_FIXTURE_BUILD_TIMEOUT_MS,
    );

    // Simulates a data migration that stopped before it was recorded. On MySQL and MariaDB, its
    // rows and schema changes stay, and the next run starts it again.
    it(
        'runs the data migration again when it was not recorded',
        async () => {
            const source = await open('again');
            const esc = (name: string) => source.driver.escape(name);
            await deleteAllRows(source);
            const untilData = files.slice(0, files.findIndex(file => file.includes('3-data')) + 1);
            await runMigrations(untilData, source);

            await execute(source, `DELETE FROM ${esc('migrations')} WHERE ${esc('name')} LIKE '%3Data%'`);
            expect(await runMigrations(files, source)).toHaveLength(files.length - untilData.length + 1);

            expect(await verify(source)).toMatchObject(upgraded);
        },
        V3_FIXTURE_BUILD_TIMEOUT_MS,
    );

    it(
        'refuses a database with data and no default Channel, before it changes the schema',
        async () => {
            const source = await open('refused');
            const esc = (name: string) => source.driver.escape(name);

            await execute(
                source,
                `UPDATE ${esc('channel')} SET ${esc('code')} = 'renamed' WHERE ${esc('code')} = '__default_channel__'`,
            );
            await expect(runMigrations(files, source)).rejects.toThrow(
                /prepareChannelsMigration: the database has no default Channel .* have rows: channel, /,
            );

            await execute(source, `DELETE FROM ${esc('channel')}`);
            await expect(runMigrations(files, source)).rejects.toThrow(
                /prepareChannelsMigration: the database has no default Channel .* have rows: .*\bcustomer\b/,
            );
            expect(await hasTable(source, 'store')).toBe(false);
        },
        V3_FIXTURE_BUILD_TIMEOUT_MS,
    );

    it(
        'refuses a database with a single row, in each migration that needs the default Channel',
        async () => {
            const source = await open('single_row');
            const esc = (name: string) => source.driver.escape(name);
            await deleteAllRows(source);
            const insertTag = () =>
                execute(source, `INSERT INTO ${esc('tag')} (${esc('value')}) VALUES ('left over')`);
            const deleteTags = () => execute(source, `DELETE FROM ${esc('tag')}`);

            await insertTag();
            await expect(runMigrations(files, source)).rejects.toThrow(
                /prepareChannelsMigration: .* have rows: (\w+\.)?tag\./,
            );
            await deleteTags();
            const beforeData = files.slice(
                0,
                files.findIndex(file => file.includes('3-data')),
            );
            await runMigrations(beforeData, source);

            await insertTag();
            await expect(runMigrations(files, source)).rejects.toThrow(
                /migrateChannelsFromV3: .* have rows: (\w+\.)?tag\./,
            );
            await deleteTags();

            // A row of a plugin entity of the mapping, whose Channels the migration would read
            const ownedThing = esc(source.getMetadata(TestOwnedThing).tableName);
            await execute(source, `INSERT INTO ${ownedThing} (${esc('code')}) VALUES ('left over')`);
            await expect(runMigrations(files, source)).rejects.toThrow(
                /migrateChannelsFromV3: .* have rows: .*test_owned_thing/,
            );
            await expect(
                withRunner(source, queryRunner =>
                    migrateOwnedEntity(queryRunner, TestOwnedThing, { channelJoinTable }),
                ),
            ).rejects.toThrow('the default Channel has no Store');
            await execute(source, `DELETE FROM ${ownedThing}`);

            // The migration that removes the v3 tables refuses while the data migration has not run
            const [removal] = files.filter(file => file.includes('4-deferred-schema'));
            await expect(runMigrations([removal], source)).rejects.toThrow(
                'Call migrateChannelsFromV3() first',
            );

            await runMigrations(files, source);
            expect(await verify(source)).toMatchObject(upgraded);
        },
        V3_FIXTURE_BUILD_TIMEOUT_MS,
    );
});
