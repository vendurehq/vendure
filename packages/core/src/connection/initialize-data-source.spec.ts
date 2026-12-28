import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Column, DataSource, Entity, MigrationInterface, PrimaryGeneratedColumn, QueryRunner } from 'typeorm';
import { SqljsDriver } from 'typeorm/driver/sqljs/SqljsDriver';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initializeDataSource, pinMysqlSessionTimezone } from './initialize-data-source';

function fakeMysqlDataSource(timezone?: string) {
    const pools: EventEmitter[] = [];
    const createPool = () => {
        const pool = new EventEmitter();
        pools.push(pool);
        return pool;
    };
    // Shaped like mysql2's PoolCluster, which creates its member pools in add()
    const createPoolCluster = () => {
        const cluster: any = new EventEmitter();
        cluster._nodes = {};
        cluster.add = (id: string) => {
            cluster._nodes[id] = { id, pool: createPool() };
        };
        return cluster;
    };
    const dataSource = {
        options: { type: 'mysql', timezone },
        driver: { mysql: { createPool, createPoolCluster } },
    } as unknown as DataSource;
    return { dataSource, pools };
}

function connect(pool: EventEmitter) {
    const connection = { query: vi.fn() };
    pool.emit('connection', connection);
    return connection;
}

describe('pinMysqlSessionTimezone()', () => {
    it('sets the session time_zone on each new pooled connection', () => {
        const { dataSource, pools } = fakeMysqlDataSource('Z');
        pinMysqlSessionTimezone(dataSource);
        (dataSource.driver as any).mysql.createPool({});
        const connection = connect(pools[0]);
        expect(connection.query).toHaveBeenCalledWith("SET time_zone = '+00:00'", expect.any(Function));
    });

    it('also hooks the pools of a replication cluster', () => {
        const { dataSource, pools } = fakeMysqlDataSource('Z');
        pinMysqlSessionTimezone(dataSource);
        const cluster = (dataSource.driver as any).mysql.createPoolCluster({});
        cluster.add('MASTER', {});
        cluster.add('SLAVE0', {});
        expect(pools).toHaveLength(2);
        for (const pool of pools) {
            expect(connect(pool).query).toHaveBeenCalledWith(
                "SET time_zone = '+00:00'",
                expect.any(Function),
            );
        }
    });

    it('leaves the session alone when the driver writes local time', () => {
        const { dataSource, pools } = fakeMysqlDataSource('local');
        pinMysqlSessionTimezone(dataSource);
        (dataSource.driver as any).mysql.createPool({});
        expect(connect(pools[0]).query).not.toHaveBeenCalled();
    });
});

describe('initializeDataSource() with synchronize', () => {
    /** An sql.js database with the given tables, each with an id column only. */
    async function databaseWithTables(tables: string[]): Promise<Uint8Array> {
        const dataSource = await new DataSource({ type: 'sqljs' }).initialize();
        try {
            for (const table of tables) {
                await dataSource.query(`CREATE TABLE "${table}" ("id" integer PRIMARY KEY NOT NULL)`);
            }
            return (dataSource.driver as SqljsDriver).export();
        } finally {
            await dataSource.destroy();
        }
    }

    it('refuses a database which Vendure v3 created, and points to the upgrade guide and command', async () => {
        const database = await databaseWithTables(['channel', 'product']);

        await expect(initializeDataSource({ type: 'sqljs', database, synchronize: true })).rejects.toThrow(
            /created by Vendure v3[\s\S]*Set synchronize to false[\s\S]*migrating-from-v3\/database-migration[\s\S]*npx vendure migrate upgrade status/,
        );
    });

    it('synchronizes a database whose Channels have been migrated to Stores', async () => {
        const database = await databaseWithTables(['channel', 'store']);

        const dataSource = await initializeDataSource({ type: 'sqljs', database, synchronize: true });
        await dataSource.destroy();
    });
});

@Entity('renamed_thing')
class RenamedThing {
    @PrimaryGeneratedColumn() id: number;
    @Column() newName: string;
}

class RenameColumnMigration1700000000000 implements MigrationInterface {
    async up(queryRunner: QueryRunner) {
        await queryRunner.query('ALTER TABLE "renamed_thing" RENAME COLUMN "oldName" TO "newName"');
    }
    async down() {
        /* not needed */
    }
}

class FailingMigration1700000000001 implements MigrationInterface {
    async up() {
        throw new Error('migration failed');
    }
    async down() {
        /* not needed */
    }
}

describe('initializeDataSource() with migrations', () => {
    const dbFile = path.join(os.tmpdir(), `vendure-init-ds-${process.pid}.sqlite`);
    afterEach(() => fs.rmSync(dbFile, { force: true }));

    async function createRenamedThingTable() {
        const setup = await new DataSource({ type: 'better-sqlite3', database: dbFile }).initialize();
        await setup.query(
            'CREATE TABLE "renamed_thing" ("id" integer PRIMARY KEY, "oldName" varchar NOT NULL)',
        );
        await setup.query(`INSERT INTO "renamed_thing" VALUES (1, 'kept')`);
        await setup.destroy();
    }

    it('runs migrations before schema synchronization, as TypeORM does', async () => {
        await createRenamedThingTable();
        const dataSource = await initializeDataSource({
            type: 'better-sqlite3',
            database: dbFile,
            entities: [RenamedThing],
            migrations: [RenameColumnMigration1700000000000],
            migrationsRun: true,
            synchronize: true,
        });
        expect(await dataSource.query('SELECT "newName" FROM "renamed_thing"')).toEqual([
            { newName: 'kept' },
        ]);
        expect(dataSource.options.synchronize).toBe(true);
        expect(dataSource.options.migrationsRun).toBe(true);
        await dataSource.destroy();
    });

    it('destroys the DataSource when a migration fails', async () => {
        await createRenamedThingTable();
        const destroy = vi.spyOn(DataSource.prototype, 'destroy');
        await expect(
            initializeDataSource({
                type: 'better-sqlite3',
                database: dbFile,
                entities: [RenamedThing],
                migrations: [FailingMigration1700000000001],
                migrationsRun: true,
            }),
        ).rejects.toThrow('migration failed');
        expect(destroy).toHaveBeenCalledTimes(1);
        expect(destroy.mock.contexts[0]).toMatchObject({ isInitialized: false });
        destroy.mockRestore();
    });
});
