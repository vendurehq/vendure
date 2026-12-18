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
import {
    dropV3Fixture,
    fixtureDbOf,
    LoadedV3Fixture,
    loadV3Fixture,
    V3_FIXTURE_BUILD_TIMEOUT_MS,
    V3_FIXTURE_CUSTOM_FIELDS,
} from '@tools/e2e/v3-fixtures';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DataSource, DataSourceOptions } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI_DIR = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(CLI_DIR, '..');
const requireHere = createRequire(__filename);
const DB = fixtureDbOf();
const MINOR = '3.8';
/** A full upgrade of the fixture takes a few seconds on SQLite, and up to a minute on a server. */
const RUN_TIMEOUT_MS = 5 * 60_000;

/** The folder of an installed package, whose `exports` may not include its package.json. */
function packageDir(name: string): string {
    let dir = path.dirname(requireHere.resolve(name));
    while (!fs.existsSync(path.join(dir, 'package.json')) || readName(dir) !== name) {
        dir = path.dirname(dir);
    }
    return dir;
}

function readName(dir: string): string {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).name;
}

interface CliRun {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    envelope: {
        status?: string;
        output?: any;
        error?: { code: string; message: string };
        needs?: Array<{ kind: string; consent?: string; digest?: string }>;
    };
    stderr: string;
}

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
 * A v4 project around a fixture database, which its config names, and a second fixture database
 * that is the copy the rehearsal runs on. The project's migrations folder has the v3 migration
 * that the fixture recorded, and its decisions file answers the decisions the preview asks for.
 */
class RehearseProject {
    private constructor(
        readonly dir: string,
        /** The database of the config. */
        readonly configured: LoadedV3Fixture,
        /** The copy. */
        readonly copy: LoadedV3Fixture,
    ) {}

    static async create(name: string): Promise<RehearseProject> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vendure-rehearse-${name}-`));
        const load = (suffix: string) =>
            loadV3Fixture(MINOR, DB, {
                name: `rehearse_${name}_${suffix}`.replace(/-/g, '_'),
                sqliteDir: dir,
                sqliteDriver: 'better-sqlite3',
            });
        const project = new RehearseProject(dir, await load('prod'), await load('copy'));
        project.writeFiles();
        // The fixture's Supplier plugin is not part of this project: without its entity, its v3 join
        // table has no v4 shape, which the preflight refuses
        await project.query(project.copy, async dataSource => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                await queryRunner.dropTable('supplier_channels_channel');
            } finally {
                await queryRunner.release();
            }
        });
        return project;
    }

    private writeFiles() {
        const modules = path.join(this.dir, 'node_modules');
        fs.mkdirSync(path.join(modules, '@vendure'), { recursive: true });
        fs.symlinkSync(path.join(PACKAGES_DIR, 'core'), path.join(modules, '@vendure/core'), 'dir');
        fs.symlinkSync(path.join(PACKAGES_DIR, 'common'), path.join(modules, '@vendure/common'), 'dir');
        fs.symlinkSync(packageDir('typeorm'), path.join(modules, 'typeorm'), 'dir');
        this.write('package.json', {
            name: 'v4-shop',
            private: true,
            dependencies: { '@vendure/core': '4.0.0' },
        });
        this.write('tsconfig.json', {
            compilerOptions: {
                module: 'commonjs',
                target: 'es2022',
                strict: true,
                esModuleInterop: true,
                skipLibCheck: true,
                experimentalDecorators: true,
            },
        });
        fs.mkdirSync(path.join(this.dir, 'src'));
        fs.writeFileSync(
            path.join(this.dir, 'src/vendure-config.ts'),
            `import { NoopLogger, VendureConfig } from '@vendure/core';
import path from 'node:path';

const upgrade = JSON.parse(process.env.UPGRADE_E2E_CONFIG ?? '{}');

export const config: VendureConfig = {
    apiOptions: { port: 3000 },
    authOptions: { tokenMethod: 'bearer' },
    logger: new NoopLogger(),
    dbConnectionOptions: {
        ...upgrade.dbConnectionOptions,
        synchronize: false,
        logging: false,
        migrations: [path.join(__dirname, '../migrations/*.ts')],
    },
    paymentOptions: { paymentMethodHandlers: [] },
    customFields: upgrade.customFields,
    plugins: [],
};
`,
        );
        const migrations = path.join(this.dir, 'migrations');
        fs.mkdirSync(migrations);
        for (const name of this.configured.manifest.migrations) {
            const timestamp = /(\d+)$/.exec(name)![1];
            fs.writeFileSync(
                path.join(migrations, `${timestamp}-v3.ts`),
                `export class ${name} { async up() {} async down() {} }\n`,
            );
        }
        this.write('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            // No pure Seller: once the v3 tables are gone, the count of Stores after the upgrade includes
            // the Store that the conversion keeps for a pure Seller, which the preview does not predict
            sellerChannels: { 'bobs-parts': 'seller-and-store', 'alices-wares': 'seller-and-store' },
            customerPools: 'shared',
            // Vendure 3.8 wrote every order line of the fixture, so none is from before its rescale.
            // On Postgres the preview finds one, as the session timezone of the fixture shifts the
            // timestamps, and asks.
            v38RescaleRan: true,
        });
    }

    private write(file: string, content: object) {
        fs.writeFileSync(path.join(this.dir, file), `${JSON.stringify(content, null, 2)}\n`);
    }

    /**
     * Runs the built CLI in the project, and returns the envelope of its JSON output. The config
     * of the project names `configured`.
     */
    cli(args: string[], env: Record<string, string> = {}): CliRun {
        const child = spawnSync(process.execPath, [path.join(CLI_DIR, 'dist/cli.js'), ...args, '--json'], {
            cwd: this.dir,
            encoding: 'utf-8',
            env: {
                ...process.env,
                UPGRADE_E2E_CONFIG: JSON.stringify({
                    dbConnectionOptions: this.configured.dbConnectionOptions,
                    customFields: V3_FIXTURE_CUSTOM_FIELDS,
                }),
                ...env,
            },
            maxBuffer: 64 * 1024 * 1024,
        });
        const last = child.stdout.trim().split('\n').at(-1);
        return {
            exitCode: child.status,
            signal: child.signal,
            envelope: last ? JSON.parse(last) : {},
            stderr: child.stderr,
        };
    }

    /** `rehearse` on `--db-url`, with each consent it asks for given, as a caller that agreed would. */
    rehearse(dbUrl: string, args: string[] = []): CliRun {
        const consents: string[] = [];
        for (let attempt = 0; attempt < 3; attempt++) {
            const result = this.cli([
                'migrate',
                'upgrade',
                'rehearse',
                '--db-url',
                dbUrl,
                ...args,
                ...consents,
            ]);
            const needs = (result.envelope.needs ?? []).filter(need => need.kind === 'consent');
            if (result.envelope.status !== 'incomplete' || !needs.length) {
                return result;
            }
            for (const need of needs) {
                consents.push(
                    `--${need.consent!.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`,
                    need.digest!,
                );
            }
        }
        throw new Error('rehearse kept asking for consents');
    }

    files(): string[] {
        return fs.readdirSync(path.join(this.dir, 'migrations')).sort();
    }

    async query<T>(fixture: LoadedV3Fixture, work: (dataSource: DataSource) => Promise<T>): Promise<T> {
        const dataSource = new DataSource({
            ...fixture.dbConnectionOptions,
            entities: [],
            synchronize: false,
            logging: false,
        });
        await dataSource.initialize();
        try {
            return await work(dataSource);
        } finally {
            await dataSource.destroy();
        }
    }

    /**
     * A hash of what a database holds: each table with its columns and its row count, and the
     * migrations it has recorded. Two reads of a database nothing changed give the same hash.
     */
    fingerprint(fixture: LoadedV3Fixture): Promise<string> {
        return this.query(fixture, async dataSource => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                const listing =
                    DB === 'sqlite'
                        ? `SELECT name AS name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
                        : `SELECT table_name AS name FROM information_schema.tables
                           WHERE table_type = 'BASE TABLE' AND table_schema = ${DB === 'postgres' ? 'current_schema()' : 'DATABASE()'}`;
                const names: string[] = (await queryRunner.query(listing))
                    .map((row: { name?: string; NAME?: string }) => row.name ?? row.NAME!)
                    .sort((x: string, y: string) => x.localeCompare(y));
                const parts: unknown[] = [];
                for (const name of names) {
                    const [{ n }] = await queryRunner.query(
                        `SELECT COUNT(*) AS n FROM ${dataSource.driver.escape(name)}`,
                    );
                    const table = await queryRunner.getTable(name);
                    parts.push([name, table?.columns.map(c => `${c.name}:${c.type}`), Number(n)]);
                }
                const migrations = await queryRunner.query(
                    `SELECT ${dataSource.driver.escape('name')} AS name FROM ${dataSource.driver.escape('migrations')} ORDER BY name`,
                );
                parts.push(migrations);
                return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
            } finally {
                await queryRunner.release();
            }
        });
    }

    async executedMigrations(fixture: LoadedV3Fixture): Promise<string[]> {
        return this.query(fixture, async dataSource => {
            const rows: Array<{ name: string }> = await dataSource.query(
                `SELECT ${dataSource.driver.escape('name')} AS ${dataSource.driver.escape('name')} FROM ${dataSource.driver.escape('migrations')}`,
            );
            return rows.map(row => row.name);
        });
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
            await dropV3Fixture(this.configured);
        } finally {
            fs.rmSync(this.dir, { recursive: true, force: true });
        }
    }
}

/** The part of each upgrade migration that ran, such as `2-schema`. */
function partsOf(migrations: string[]): string[] {
    return migrations.map(name =>
        /^V4Upgrade(\w+?)\d+$/
            .exec(name)![1]
            .replace(/([a-z])([A-Z])/g, '$1-$2')
            .replace(/^(\d)/, '$1-')
            .toLowerCase(),
    );
}

const expectedParts = [
    ...(DB === 'postgres' ? ['timestamptz'] : []),
    '1-prepare',
    '2-schema',
    '3-data',
    '4-deferred-schema',
    'order-pricing-backfill',
    'order-pricing-constraints',
];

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
        });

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
                expect(partsOf(output.migrationsRan)).toEqual(expectedParts);
                expect(
                    partsOf(output.migrationSeconds.map((m: { migration: string }) => m.migration)),
                ).toEqual(expectedParts);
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
                expect(partsOf(executed.filter(name => name.startsWith('V4')))).toEqual(expectedParts);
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
        });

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
                    expectedParts.filter(part => part !== '4-deferred-schema'),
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
