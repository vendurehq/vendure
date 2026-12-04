/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    Customer,
    CustomerGroup,
    CustomerPoolsMigrationResult,
    migrateCustomersToPools,
    TransactionalConnection,
} from '@vendure/core';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import {
    assertCustomerPoolsMigrated,
    assertNoCustomersWithoutPoolToSynchronize,
} from '@vendure/core/dist/migration-utils/v4_0_customer_pools';
import fs from 'fs-extra';
import path from 'path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, summarizeChannels, v3ChannelFixtures } from './fixtures/v3-channels';

describe('v3 multi-channel fixtures', () => {
    const config = testConfig();

    describe.each(v3ChannelFixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let ds: DataSource;
        const migrationsDir = path.join(
            __dirname,
            '__data__',
            `migrate-stores-fixtures-${fixture.name}-${process.env.DB ?? 'sqljs'}`,
        );

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
            ds = loaded.server.app.get(TransactionalConnection).rawConnection;
            await fs.remove(migrationsDir);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
            await fs.remove(migrationsDir);
        });

        it('has the expected data in each channel', async () => {
            expect(await summarizeChannels(loaded.server)).toMatchSnapshot();
        });

        async function withQueryRunner<T>(fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
            const qr = ds.createQueryRunner();
            try {
                return await fn(qr);
            } finally {
                await qr.release();
            }
        }

        /** Removes the poolId columns, with their indexes and foreign keys, as in a v3 database. */
        async function toV3Shape() {
            await withQueryRunner(async qr => {
                // SQLite rebuilds the table, which the foreign keys to it would block
                const sqlite = ['sqljs', 'sqlite', 'better-sqlite3'].includes(ds.options.type);
                if (sqlite) {
                    await qr.query('PRAGMA foreign_keys = OFF');
                }
                for (const entity of [Customer, CustomerGroup]) {
                    const tablePath = ds.getMetadata(entity).tablePath;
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

        /** Runs the migrations, as `vendure migrate` would. */
        async function runMigrations(migrations: MigrationInterface[]) {
            ds.migrations.splice(0, ds.migrations.length, ...migrations);
            try {
                await ds.runMigrations({ transaction: 'each' });
            } finally {
                ds.migrations.splice(0, ds.migrations.length);
            }
        }

        /** A migration which calls migrateCustomersToPools(), as the guide shows. */
        function poolsMigration(timestamp: number, results: CustomerPoolsMigrationResult[]) {
            return {
                name: `CustomerPools${timestamp}`,
                async up(qr: QueryRunner) {
                    results.push(await migrateCustomersToPools(qr));
                },
                async down() {
                    // Not needed
                },
            };
        }

        async function poolIdsOf(entity: typeof Customer | typeof CustomerGroup) {
            const rows = await ds.getRepository(entity).find({ withDeleted: true });
            return rows.map((row: Customer | CustomerGroup) => String(row.poolId));
        }

        // The v4 migration of a v3 database adds the poolId columns nullable, and
        // migrateCustomersToPools() puts every Customer and CustomerGroup on the default pool.
        it('migrates the customers of a v3 database to the default pool', async () => {
            const customerCount = await ds.getRepository(Customer).count({ withDeleted: true });
            const groupCount = await ds.getRepository(CustomerGroup).count();
            expect(customerCount).toBeGreaterThan(0);
            await toV3Shape();
            await withQueryRunner(qr => expect(assertCustomerPoolsMigrated(qr)).rejects.toThrow('poolId'));
            await withQueryRunner(qr =>
                expect(assertNoCustomersWithoutPoolToSynchronize(qr)).rejects.toThrow('synchronize to false'),
            );

            const schemaFile = await writeMigrationFiles(ds, { name: 'v4-upgrade', outputDir: migrationsDir });
            const source = await fs.readFile(schemaFile!, 'utf-8');
            expect(source).toContain('migrateCustomersToPools()');
            const module = await import(schemaFile!);
            const MigrationClass = Object.values(module)[0] as new () => MigrationInterface;
            await runMigrations([new MigrationClass()]);
            // The schema migration adds the columns nullable, so the rows have no pool yet
            await withQueryRunner(qr =>
                expect(assertCustomerPoolsMigrated(qr)).rejects.toThrow('have no CustomerPool'),
            );

            const results: CustomerPoolsMigrationResult[] = [];
            await runMigrations([poolsMigration(Date.now(), results)]);
            expect(results[0].assignedToDefaultPool).toEqual({
                customer: customerCount,
                customer_group: groupCount,
            });
            const defaultPool = await ds.getRepository('CustomerPool').findOneByOrFail({ code: 'default' });
            expect(new Set(await poolIdsOf(Customer))).toEqual(new Set([String(defaultPool.id)]));
            expect(new Set([String(defaultPool.id), ...(await poolIdsOf(CustomerGroup))]).size).toBe(1);
            await withQueryRunner(async qr => {
                for (const entity of [Customer, CustomerGroup]) {
                    const table = (await qr.getTable(ds.getMetadata(entity).tablePath))!;
                    expect(table.findColumnByName('poolId')!.isNullable).toBe(false);
                }
                await assertCustomerPoolsMigrated(qr);
            });

            // A second run finds nothing to do
            await runMigrations([poolsMigration(Date.now() + 1, results)]);
            expect(results[1].assignedToDefaultPool).toEqual({ customer: 0, customer_group: 0 });
        });
    });
});
