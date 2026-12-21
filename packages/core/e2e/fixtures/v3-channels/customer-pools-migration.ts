/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Customer, CustomerGroup, StoreService, TransactionalConnection } from '@vendure/core';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import {
    CustomerPoolsMigrationOptions,
    CustomerPoolsMigrationResult,
    migrateCustomersToPools,
    migrateCustomerStoreLinks,
} from '@vendure/core/upgrade';
import fs from 'fs-extra';
import { DataSource, MigrationInterface, QueryRunner, Table, TableColumn, TableForeignKey } from 'typeorm';

import { getActiveCustomerDocument } from '../../graphql/shop-definitions';

import { fixtureLoginDocument } from './fixture-definitions';
import { LoadedFixture } from './types';
import { writeV3OrderChannelRows } from './v3-channel-tables';

/**
 * Turns a fixture database into the shape of a v3 database for the customer pools migration, and
 * runs the v4 migrations against it as `vendure migrate` would.
 */
export class CustomerPoolsMigrationRunner {
    readonly ds: DataSource;
    private migrationCount = 0;

    constructor(
        private readonly loaded: LoadedFixture,
        private readonly migrationsDir: string,
    ) {
        this.ds = loaded.server.app.get(TransactionalConnection).rawConnection;
    }

    async withQueryRunner<T>(fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
        const qr = this.ds.createQueryRunner();
        try {
            return await fn(qr);
        } finally {
            await qr.release();
        }
    }

    /**
     * Removes the poolId columns, with their indexes and foreign keys, and turns the Store links of
     * the Customers back into the v3 Channel memberships, as in a v3 database. v3 also made every
     * Customer a member of the default Channel, and put each Order in the Channels of its Store and
     * of the default Channel.
     */
    async toV3Shape() {
        await writeV3OrderChannelRows(this.ds);
        await this.toV3Memberships();
        await this.withQueryRunner(async qr => {
            // SQLite rebuilds the table, which the foreign keys to it would block
            const sqlite = ['sqljs', 'sqlite', 'better-sqlite3'].includes(this.ds.options.type);
            if (sqlite) {
                await qr.query('PRAGMA foreign_keys = OFF');
            }
            for (const entity of [Customer, CustomerGroup]) {
                const tablePath = this.ds.getMetadata(entity).tablePath;
                const table = (await qr.getTable(tablePath))!;
                for (const fk of table.foreignKeys.filter(k => k.columnNames.includes('poolId'))) {
                    await qr.dropForeignKey(table, fk);
                }
                for (const index of table.indices.filter(i => i.columnNames.includes('poolId'))) {
                    await qr.dropIndex(table, index);
                }
                await qr.dropColumn(table, 'poolId');
            }
            if (sqlite) {
                await qr.query('PRAGMA foreign_keys = ON');
            }
        });
    }

    /**
     * Generates the v4 schema migration of the database, as `vendure migrate generate` would, runs
     * it, and returns its source.
     */
    async runSchemaMigration(): Promise<string> {
        await fs.remove(this.migrationsDir);
        const schemaFile = await writeMigrationFiles(this.ds, {
            name: 'v4-upgrade',
            outputDir: this.migrationsDir,
        });
        const source = await fs.readFile(schemaFile!, 'utf-8');
        const module = await import(schemaFile!);
        const MigrationClass = Object.values(module)[0] as new () => MigrationInterface;
        await this.runMigrations([new MigrationClass()]);
        return source;
    }

    private async toV3Memberships() {
        await this.withQueryRunner(async qr => {
            if (await qr.hasTable('customer_channels_channel')) {
                return;
            }
            const esc = (name: string) => this.ds.driver.escape(name);
            const links = (await qr.getTable('customer_store'))!;
            const copied = links.columns.filter(col => !['storeId', 'createdAt'].includes(col.name));
            const channelId = new TableColumn({
                ...links.columns.find(col => col.name === 'storeId')!,
                name: 'channelId',
                isPrimary: true,
            });
            // With the v3 foreign keys, so that deleting a Customer or Channel removes its memberships
            await qr.createTable(
                new Table({
                    name: 'customer_channels_channel',
                    columns: [...copied.map(col => new TableColumn({ ...col })), channelId],
                    foreignKeys: [
                        new TableForeignKey({
                            columnNames: ['customerId'],
                            referencedTableName: 'customer',
                            referencedColumnNames: ['id'],
                            onDelete: 'CASCADE',
                        }),
                        new TableForeignKey({
                            columnNames: ['channelId'],
                            referencedTableName: 'channel',
                            referencedColumnNames: ['id'],
                            onDelete: 'CASCADE',
                        }),
                    ],
                }),
                false,
                true,
            );
            const names = copied.map(col => esc(col.name));
            await qr.query(
                `INSERT INTO ${esc('customer_channels_channel')} (${[...names, esc('channelId')].join(', ')})
                 SELECT ${[...names, esc('storeId')].join(', ')} FROM ${esc('customer_store')}`,
            );
            const [defaultChannel] = await qr.query(
                `SELECT ${esc('id')} FROM ${esc('channel')} WHERE ${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'`,
            );
            await qr.query(
                `INSERT INTO ${esc('customer_channels_channel')} (${esc('customerId')}, ${esc('channelId')})
                 SELECT c.${esc('id')}, '${String(defaultChannel.id)}' FROM ${esc('customer')} c
                 WHERE NOT EXISTS (SELECT 1 FROM ${esc('customer_channels_channel')} m
                     WHERE m.${esc('customerId')} = c.${esc('id')} AND m.${esc('channelId')} = '${String(defaultChannel.id)}')`,
            );
            await qr.query(`DELETE FROM ${esc('customer_store')}`);
        });
    }

    /** Runs `fn` in a migration, in the migration's transaction, and returns its result. */
    async runInMigration<T>(fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
        const results: T[] = [];
        await this.runMigrations([
            {
                name: `CustomerPoolsStep${Date.now()}${this.migrationCount++}`,
                async up(qr: QueryRunner) {
                    results.push(await fn(qr));
                },
                async down() {
                    // Not needed
                },
            },
        ]);
        this.loaded.server.app.get(StoreService).clearStoreCaches();
        return results[0];
    }

    /** Runs migrateCustomersToPools() in a migration, as the guide shows, and returns its result. */
    async migrateCustomersToPools(
        options?: CustomerPoolsMigrationOptions,
    ): Promise<CustomerPoolsMigrationResult> {
        const results: CustomerPoolsMigrationResult[] = [];
        await this.runMigrations([
            {
                name: `CustomerPools${Date.now()}${this.migrationCount++}`,
                async up(qr: QueryRunner) {
                    results.push(await migrateCustomersToPools(qr, options));
                    // As the guide shows: the memberships become Store links once the pools are set
                    if (!options?.dryRun) {
                        await migrateCustomerStoreLinks(qr, {
                            defaultChannelIsStorefront: options?.defaultChannelIsStorefront,
                        });
                    }
                },
                async down() {
                    // Not needed
                },
            },
        ]);
        // The server restarts after the migrations of an upgrade. This one keeps running, so it
        // drops the Stores it has cached with their old pools.
        this.loaded.server.app.get(StoreService).clearStoreCaches();
        return results[0];
    }

    async cleanUp() {
        await fs.remove(this.migrationsDir);
    }

    private async runMigrations(migrations: MigrationInterface[]) {
        this.ds.migrations.splice(0, this.ds.migrations.length, ...migrations);
        try {
            await this.ds.runMigrations({ transaction: 'each' });
        } finally {
            this.ds.migrations.splice(0, this.ds.migrations.length);
        }
    }
}

/**
 * Who can sign in where: for every Channel and every email address, the result of a Shop API login
 * with the fixture password, and the active Customer after it.
 */
export async function signInMatrix(
    loaded: LoadedFixture,
    emailAddresses: string[],
): Promise<Record<string, { login: string; activeCustomer: { id: string; emailAddress: string } | null }>> {
    const { shopClient } = loaded;
    const matrix: Awaited<ReturnType<typeof signInMatrix>> = {};
    for (const [code, { token }] of Object.entries(loaded.channels).sort(([a], [b]) => a.localeCompare(b))) {
        for (const emailAddress of emailAddresses) {
            shopClient.setSalesChannelToken(token);
            await shopClient.asAnonymousUser();
            const { login } = await shopClient.query(fixtureLoginDocument, {
                username: emailAddress,
                password: 'test',
            });
            const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
            matrix[`${code} ${emailAddress}`] = {
                login: 'identifier' in login ? login.identifier : login.errorCode,
                activeCustomer,
            };
        }
    }
    await shopClient.asAnonymousUser();
    return matrix;
}
