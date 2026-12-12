import { Type } from '@vendure/common/lib/shared-types';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    Column,
    DataSource,
    DefaultNamingStrategy,
    Entity,
    JoinTable,
    ManyToMany,
    ManyToOne,
    MigrationInterface,
    NamingStrategyInterface,
    PrimaryColumn,
    PrimaryGeneratedColumn,
    QueryRunner,
} from 'typeorm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { AutoIncrementIdStrategy } from '../../../config/entity/auto-increment-id-strategy';
import { initializeDataSource } from '../../../connection/initialize-data-source';
import { RegisteredAssignmentEntityOptions } from '../../../entity/channel-assignment/channel-assignment-registry';
import { coreEntitiesMap } from '../../../entity/entities';
import { setEntityIdStrategy } from '../../../entity/set-entity-id-strategy';

@Entity('channel')
class TestChannel {
    @PrimaryGeneratedColumn() id: number;
}

// A ChannelAware entity whose junction is not synchronized, with a matching assignment entity
@Entity('thing')
class Thing {
    @PrimaryGeneratedColumn() id: number;
    @ManyToMany(() => TestChannel)
    @JoinTable({ synchronize: false })
    channels: TestChannel[];
}
@Entity('thing_channels_channel')
class ThingChannel {
    @PrimaryColumn() thingId: number;
    @PrimaryColumn() channelId: number;
    @Column({ nullable: true }) flag: boolean;
}

// An assignment entity on a junction which TypeORM still synchronizes
@Entity('synced_thing')
class SyncedThing {
    @PrimaryGeneratedColumn() id: number;
    @ManyToMany(() => TestChannel)
    @JoinTable()
    channels: TestChannel[];
}
@Entity('synced_thing_channels_channel')
class SyncedThingChannel {
    @PrimaryColumn() syncedThingId: number;
    @PrimaryColumn() channelId: number;
    @Column({ nullable: true }) flag: boolean;
}

// A junction which is not synchronized, with no assignment entity
@Entity('orphan_thing')
class OrphanThing {
    @PrimaryGeneratedColumn() id: number;
    @ManyToMany(() => TestChannel)
    @JoinTable({ synchronize: false })
    channels: TestChannel[];
}

// An assignment entity whose key columns don't match the junction (e.g. another naming strategy)
@Entity('mismatched_thing')
class MismatchedThing {
    @PrimaryGeneratedColumn() id: number;
    @ManyToMany(() => TestChannel)
    @JoinTable({ synchronize: false })
    channels: TestChannel[];
}
@Entity('mismatched_thing_channels_channel')
class MismatchedThingChannel {
    @PrimaryColumn() mismatched_thing_id: number;
    @PrimaryColumn() channelId: number;
}

// An assignment entity declaring a relation outside of its custom fields
@Entity('related_thing')
class RelatedThing {
    @PrimaryGeneratedColumn() id: number;
    @ManyToMany(() => TestChannel)
    @JoinTable({ synchronize: false })
    channels: TestChannel[];
}
@Entity('related_thing_channels_channel')
class RelatedThingChannel {
    @PrimaryColumn() relatedThingId: number;
    @PrimaryColumn() channelId: number;
    @ManyToOne(() => TestChannel) featuredChannel: TestChannel;
}

const registryEntry = (entity: () => any, entityProperty: string, tableName: string) =>
    ({ entity, entityProperty, tableName }) as RegisteredAssignmentEntityOptions;

const registry = new Map<any, RegisteredAssignmentEntityOptions>([
    [ThingChannel, registryEntry(() => Thing, 'thing', 'thing_channels_channel')],
    [SyncedThingChannel, registryEntry(() => SyncedThing, 'syncedThing', 'synced_thing_channels_channel')],
    [
        MismatchedThingChannel,
        registryEntry(() => MismatchedThing, 'mismatchedThing', 'mismatched_thing_channels_channel'),
    ],
    [
        RelatedThingChannel,
        registryEntry(() => RelatedThing, 'relatedThing', 'related_thing_channels_channel'),
    ],
]);

async function metadataFor(entities: Array<new () => any>) {
    const dataSource = new DataSource({ type: 'sqljs', entities: [TestChannel, ...entities] });
    await dataSource.initialize();
    const { entityMetadatas } = dataSource;
    await dataSource.destroy();
    return entityMetadatas;
}

/**
 * Maps property names and custom column names alike to snake_case, as the `SnakeNamingStrategy`
 * of the `typeorm-naming-strategies` package does.
 */
class SnakeCaseNamingStrategy extends DefaultNamingStrategy {
    protected snake(name: string) {
        return name.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
    }
    columnName(propertyName: string, customName: string | undefined, prefixes: string[]) {
        return this.snake([...prefixes, customName ?? propertyName].join('_'));
    }
    joinColumnName(relationName: string, referencedColumnName: string) {
        return this.snake(`${relationName}_${referencedColumnName}`);
    }
    joinTableColumnName(tableName: string, propertyName: string, columnName?: string) {
        return this.snake(`${tableName}_${columnName ?? propertyName}`);
    }
}

/** Maps property names to snake_case, but keeps custom column names as they are. */
class VerbatimCustomNamesNamingStrategy extends SnakeCaseNamingStrategy {
    columnName(propertyName: string, customName: string | undefined, prefixes: string[]) {
        return customName ?? this.snake([...prefixes, propertyName].join('_'));
    }
}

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

describe('initializeDataSource()', () => {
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
