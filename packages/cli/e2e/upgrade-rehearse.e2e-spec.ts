/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * E2E tests of `vendure migrate upgrade rehearse`, on databases that a real Vendure 3.8 release
 * wrote (tools/e2e/v3-fixtures), of the database type of `DB`. The project's config points at one
 * fixture database, and the rehearsal runs on a second one, its copy. The built CLI runs in a
 * process of its own, in a v4 project whose `@vendure/core` is the repository's, as a user runs
 * it. The tests check that the rehearsal upgrades the copy and times the order pricing backfill,
 * and that the database of the config is the same afterwards, table by table and row count by row
 * count, and that the command refuses a copy that is the database of the config.
 */
import { dropV3Fixture, LoadedV3Fixture, V3_FIXTURE_BUILD_TIMEOUT_MS } from '@tools/e2e/v3-fixtures';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { DataSourceOptions } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    CliRun,
    createProjectDir,
    DB,
    loadProjectFixture,
    MINOR,
    partsOf,
    RUN_TIMEOUT_MS,
    UPGRADE_PARTS,
    UpgradeProject,
} from './upgrade-project.js';
import { tableSnapshot } from './upgrade-test-utils.js';

/** The URL of `--db-url` that opens the database of the fixture, as a user writes it. */
function urlOf(options: DataSourceOptions): string {
    const o = options as unknown as Record<string, string | number>;
    if (DB === 'sqlite') {
        return `sqlite:${o.database}`;
    }
    const protocol = DB === 'postgres' ? 'postgres' : DB;
    const user = `${encodeURIComponent(String(o.username))}:${encodeURIComponent(String(o.password))}`;
    return `${protocol}://${user}@${o.host}:${o.port}/${o.database}`;
}

/**
 * An upgrade project whose config names a fixture database, with a second fixture database that is
 * the copy the rehearsal runs on.
 */
class RehearseProject extends UpgradeProject {
    private constructor(
        dir: string,
        /** The database of the config. */
        readonly configured: LoadedV3Fixture,
        /** The copy. */
        readonly copy: LoadedV3Fixture,
    ) {
        super(dir, configured);
        // Vendure 3.8 wrote every order line of the fixture, so none is from before its rescale.
        // On Postgres the preview finds one, as the session timezone of the fixture shifts the
        // timestamps, and asks.
        this.writeDecisions({ v38RescaleRan: true });
    }

    static async create(name: string): Promise<RehearseProject> {
        const dir = createProjectDir(`rehearse-${name}`);
        const project = new RehearseProject(
            dir,
            await loadProjectFixture(dir, `rehearse_${name}_prod`),
            await loadProjectFixture(dir, `rehearse_${name}_copy`),
        );
        await project.dropSupplierJoinTable(project.copy);
        return project;
    }

    /** `rehearse` on `--db-url`, with each consent it asks for given, as a caller that agreed would. */
    rehearse(dbUrl: string, args: string[] = []): CliRun {
        return this.cliWithConsents(['migrate', 'upgrade', 'rehearse', '--db-url', dbUrl, ...args]);
    }

    /**
     * A hash of what a database holds: its tables (see {@link tableSnapshot}) and the migrations it
     * has recorded. Two reads of a database nothing changed give the same hash.
     */
    fingerprint(fixture: LoadedV3Fixture): Promise<string> {
        return this.query(async dataSource => {
            const tables = await tableSnapshot(dataSource, DB);
            const migrations: Array<{ name: string }> = await dataSource.query(
                `SELECT ${dataSource.driver.escape('name')} AS name FROM ${dataSource.driver.escape('migrations')} ORDER BY name`,
            );
            return createHash('sha256')
                .update(JSON.stringify([tables, migrations]))
                .digest('hex');
        }, fixture);
    }

    /** The bytes of the SQLite file of the database of the config, which nothing may change. */
    configuredFileHash(): string | undefined {
        if (DB !== 'sqlite') {
            return undefined;
        }
        const file = (this.configured.dbConnectionOptions as unknown as { database: string }).database;
        return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    }

    async close() {
        try {
            await dropV3Fixture(this.copy);
        } finally {
            await super.close();
        }
    }
}

describe(`vendure migrate upgrade rehearse, on a Vendure ${MINOR} database (${DB})`, () => {
    describe('a rehearsal on a copy', () => {
        let project: RehearseProject;
        let configuredBefore: string;
        let configuredFileBefore: string | undefined;

        beforeAll(async () => {
            project = await RehearseProject.create('full');
            configuredBefore = await project.fingerprint(project.configured);
            configuredFileBefore = project.configuredFileHash();
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'refuses the database of the config, and asks for no consent first',
            async () => {
                const refused = project.cli([
                    'migrate',
                    'upgrade',
                    'rehearse',
                    '--db-url',
                    urlOf(project.configured.dbConnectionOptions),
                ]);

                expect(refused.exitCode).toBe(1);
                expect(refused.envelope.error?.code).toBe('migrate.upgrade-rehearse-same-database');
                expect(refused.envelope.needs).toBeUndefined();
                expect(project.files()).not.toContainEqual(expect.stringContaining('v4-upgrade'));
                expect(await project.fingerprint(project.configured)).toBe(configuredBefore);
                expect(project.configuredFileHash()).toBe(configuredFileBefore);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'asks for the consent that the database is a copy before it changes anything',
            async () => {
                const first = project.cli([
                    'migrate',
                    'upgrade',
                    'rehearse',
                    '--db-url',
                    urlOf(project.copy.dbConnectionOptions),
                ]);

                expect(first.envelope.status).toBe('incomplete');
                expect(first.envelope.needs?.map(need => need.consent)).toEqual(['rehearseCopy']);
                expect(await project.executedMigrations(project.copy)).toEqual(
                    project.copy.manifest.migrations,
                );
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'upgrades the copy, and reports the order pricing backfill as estimated and as measured',
            () => {
                const rehearsed = project.rehearse(urlOf(project.copy.dbConnectionOptions));

                expect(
                    rehearsed.exitCode,
                    JSON.stringify(rehearsed.envelope.error ?? rehearsed.envelope.output?.findings),
                ).toBe(0);
                const output = rehearsed.envelope.output;
                expect(output).toMatchObject({ nothingToDo: false, rolling: false, finish: null });
                expect(partsOf(output.migrationsRan)).toEqual(UPGRADE_PARTS);
                expect(
                    partsOf(output.migrationSeconds.map((m: { migration: string }) => m.migration)),
                ).toEqual(UPGRADE_PARTS);
                // The orders of the fixture, which the backfill converts
                const orders = project.copy.manifest.tables.order;
                // Enough orders for 1,000 orders to be a small extrapolation, and for the rounding of
                // the times to stay under the tolerance below
                expect(orders).toBeGreaterThanOrEqual(10);
                expect(output.orderPricing).toMatchObject({
                    orders,
                    estimate: {
                        seconds: expect.any(Number),
                        secondsPer1000Orders: expect.any(Number),
                        sampleOrders: orders,
                    },
                    measured: { seconds: expect.any(Number), secondsPer1000Orders: expect.any(Number) },
                });
                const { measured, estimate } = output.orderPricing;
                expect(measured.secondsPer1000Orders).toBeCloseTo((measured.seconds / orders) * 1000, 1);
                expect(estimate.secondsPer1000Orders).toBeCloseTo((estimate.seconds / orders) * 1000, 1);
                // The checks of verify, with the counts the preview of the copy predicted
                expect(output.verify).toMatchObject({
                    phase: 'migrated',
                    schemaChanges: [],
                    dataMigrations: [],
                });
                expect(output.verify.comparison.differences).toEqual([]);
                expect(output.verify.comparison).toMatchObject({
                    file: 'the copy, before the upgrade',
                    matches: true,
                });
                expect(output.findings.filter((f: { severity: string }) => f.severity === 'blocker')).toEqual(
                    [],
                );
                // The upgrade migrations are in the folder, for the upgrade of the real database
                expect(project.files().filter(file => file.includes('v4-upgrade'))).toHaveLength(
                    output.generated.length,
                );
                expect(rehearsed.stderr).toContain('"message":"Estimating the order pricing backfill"');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'has upgraded the copy and left the database of the config as it was',
            async () => {
                const executed = await project.executedMigrations(project.copy);
                expect(partsOf(executed.filter(name => name.startsWith('V4')))).toEqual(UPGRADE_PARTS);
                expect(await project.fingerprint(project.configured)).toBe(configuredBefore);
                expect(project.configuredFileHash()).toBe(configuredFileBefore);
                expect(await project.executedMigrations(project.configured)).toEqual(
                    project.configured.manifest.migrations,
                );
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds the copy upgraded, and a second rehearsal of it has nothing to do',
            async () => {
                const verified = project.cli([
                    'migrate',
                    'upgrade',
                    'verify',
                    '--db-url',
                    urlOf(project.copy.dbConnectionOptions),
                ]);
                expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);

                const again = project.rehearse(urlOf(project.copy.dbConnectionOptions));

                expect(again.exitCode, again.envelope.error?.message).toBe(0);
                expect(again.envelope.needs).toBeUndefined();
                expect(again.envelope.output).toMatchObject({
                    nothingToDo: true,
                    migrationsRan: [],
                    orderPricing: null,
                });
                expect(await project.fingerprint(project.configured)).toBe(configuredBefore);
            },
            RUN_TIMEOUT_MS,
        );
    });

    describe('a rolling upgrade', () => {
        let project: RehearseProject;
        let configuredBefore: string;

        beforeAll(async () => {
            project = await RehearseProject.create('rolling');
            configuredBefore = await project.fingerprint(project.configured);
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'removes the v3 tables of the copy at the end, and leaves the database of the config as it was',
            async () => {
                const rehearsed = project.rehearse(urlOf(project.copy.dbConnectionOptions), ['--rolling']);

                expect(
                    rehearsed.exitCode,
                    JSON.stringify(rehearsed.envelope.error ?? rehearsed.envelope.output?.findings),
                ).toBe(0);
                const output = rehearsed.envelope.output;
                expect(partsOf(output.migrationsRan)).toEqual(
                    UPGRADE_PARTS.filter(part => part !== '4-deferred-schema'),
                );
                expect(output.rolling).toBe(true);
                expect(output.finish).toMatchObject({
                    migrationFile: expect.stringMatching(/v4-upgrade-finish\.ts$/),
                    migrationsRan: [expect.stringMatching(/^V4UpgradeFinish\d+$/)],
                });
                expect(output.verify).toMatchObject({ phase: 'migrated', legacyTables: [] });
                expect(await project.fingerprint(project.configured)).toBe(configuredBefore);
            },
            RUN_TIMEOUT_MS,
        );
    });
});
