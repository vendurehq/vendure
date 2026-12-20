/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * E2E tests of `vendure migrate upgrade generate` and `run`, on databases that a real Vendure 3.8
 * release wrote (tools/e2e/v3-fixtures), of the database type of `DB`. The built CLI runs in a
 * process of its own, in a v4 project whose `@vendure/core` is the repository's, as a user runs
 * it. The resume tests kill that process inside each kind of upgrade migration with the fault
 * hook of `runMigrations()` (`VENDURE_UPGRADE_FAULT`), and run it again.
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
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DataSource } from 'typeorm';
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

/**
 * A v4 project around a copy of the fixture: its config reads the connection from the environment
 * and declares the fixture's custom fields, its migrations folder has the v3 migration that the
 * fixture recorded, and its decisions file answers the decisions the preview asks for.
 */
class UpgradeProject {
    private constructor(
        readonly dir: string,
        readonly fixture: LoadedV3Fixture,
    ) {}

    static async create(name: string): Promise<UpgradeProject> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vendure-upgrade-${name}-`));
        const fixture = await loadV3Fixture(MINOR, DB, {
            name: `upgrade_run_${name}`.replace(/-/g, '_'),
            sqliteDir: dir,
            sqliteDriver: 'better-sqlite3',
        });
        const project = new UpgradeProject(dir, fixture);
        project.writeFiles();
        // The fixture's Supplier plugin is not part of this project: without its entity, its v3 join
        // table has no v4 shape, which the preflight refuses
        await project.query(async dataSource => {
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
        for (const name of this.fixture.manifest.migrations) {
            const timestamp = /(\d+)$/.exec(name)![1];
            fs.writeFileSync(
                path.join(migrations, `${timestamp}-v3.ts`),
                `export class ${name} { async up() {} async down() {} }\n`,
            );
        }
        this.write('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            sellerChannels: { 'bobs-parts': 'seller', 'alices-wares': 'seller-and-store' },
            customerPools: 'shared',
        });
    }

    private write(file: string, content: object) {
        fs.writeFileSync(path.join(this.dir, file), `${JSON.stringify(content, null, 2)}\n`);
    }

    /** Runs the built CLI in the project, and returns the envelope of its JSON output. */
    cli(args: string[], env: Record<string, string> = {}): CliRun {
        const child = spawnSync(process.execPath, [path.join(CLI_DIR, 'dist/cli.js'), ...args, '--json'], {
            cwd: this.dir,
            encoding: 'utf-8',
            env: {
                ...process.env,
                UPGRADE_E2E_CONFIG: JSON.stringify({
                    dbConnectionOptions: this.fixture.dbConnectionOptions,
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

    /**
     * Runs a command that asks for consents, and gives each one it asks for, as a caller that
     * agreed would: run asks for `backup` and `runUpgrade` first, and may then ask for
     * `regenerateSchema`.
     */
    cliWithConsents(args: string[], env: Record<string, string> = {}): CliRun {
        const consents: string[] = [];
        for (let attempt = 0; attempt < 3; attempt++) {
            const result = this.cli([...args, ...consents], env);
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
        throw new Error(`${args.join(' ')} kept asking for consents`);
    }

    files(): string[] {
        return fs.readdirSync(path.join(this.dir, 'migrations')).sort();
    }

    async query<T>(work: (dataSource: DataSource) => Promise<T>): Promise<T> {
        const dataSource = new DataSource({
            ...this.fixture.dbConnectionOptions,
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
     * Deletes every Order of the database, as a loss of rows in the upgrade would. Returns the
     * number of Orders deleted.
     */
    async deleteOrders(): Promise<number> {
        return this.query(async dataSource => {
            const table = dataSource.driver.escape('order');
            const [{ n }] = await dataSource.query(
                `SELECT COUNT(*) AS ${dataSource.driver.escape('n')} FROM ${table}`,
            );
            const queryRunner = dataSource.createQueryRunner();
            try {
                if (DB === 'postgres') {
                    await queryRunner.query(`TRUNCATE TABLE ${table} CASCADE`);
                } else if (DB === 'sqlite') {
                    await queryRunner.query('PRAGMA foreign_keys = OFF');
                    await queryRunner.query(`DELETE FROM ${table}`);
                } else {
                    await queryRunner.query('SET FOREIGN_KEY_CHECKS = 0');
                    await queryRunner.query(`DELETE FROM ${table}`);
                    await queryRunner.query('SET FOREIGN_KEY_CHECKS = 1');
                }
            } finally {
                await queryRunner.release();
            }
            return Number(n);
        });
    }

    async executedMigrations(): Promise<string[]> {
        return this.query(async dataSource => {
            const rows: Array<{ name: string }> = await dataSource.query(
                `SELECT ${dataSource.driver.escape('name')} AS ${dataSource.driver.escape('name')} FROM ${dataSource.driver.escape('migrations')}`,
            );
            return rows.map(row => row.name);
        });
    }

    async close() {
        try {
            await dropV3Fixture(this.fixture);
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

const isServer = DB !== 'sqlite';
const expectedParts = [
    ...(DB === 'postgres' ? ['timestamptz'] : []),
    '1-prepare',
    '2-schema',
    '3-data',
    '4-deferred-schema',
    'order-pricing-backfill',
    'order-pricing-constraints',
];

/** Checks the upgraded database as `vendure migrate upgrade verify` does. */
function expectVerified(project: UpgradeProject, phase: 'migrated' | 'finish-pending') {
    const verified = project.cli(['migrate', 'upgrade', 'verify']);
    expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);
    expect(verified.envelope.output).toMatchObject({
        phase,
        schemaChanges: [],
        dataMigrations: [],
    });
    expect(
        verified.envelope.output.findings.filter((f: { severity: string }) => f.severity === 'blocker'),
    ).toEqual([]);
}

describe(`vendure migrate upgrade generate and run, on a Vendure ${MINOR} database (${DB})`, () => {
    describe('a full upgrade', () => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await UpgradeProject.create('full');
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'generate writes the upgrade migrations, and lists them when run again',
            () => {
                const generated = project.cli(['migrate', 'upgrade', 'generate']);

                expect(generated.exitCode, generated.envelope.error?.message).toBe(0);
                expect(generated.envelope.output).toMatchObject({
                    phase: 'v3',
                    written: true,
                    rolling: false,
                });
                const files = generated.envelope.output.files.map((f: string) => path.basename(f));
                expect(files.map((f: string) => f.replace(/^\d+-v4-upgrade-|\.ts$/g, ''))).toEqual(
                    expectedParts,
                );

                const again = project.cli(['migrate', 'upgrade', 'generate']);

                expect(again.envelope.output).toMatchObject({
                    written: false,
                    files: generated.envelope.output.files,
                });
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run asks for the backup and run consents before it changes anything',
            async () => {
                const first = project.cli(['migrate', 'upgrade', 'run']);

                expect(first.envelope.status).toBe('incomplete');
                expect(first.envelope.needs?.map(need => need.consent)).toEqual(['backup', 'runUpgrade']);
                expect(await project.executedMigrations()).toEqual(project.fixture.manifest.migrations);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'preview saves the counts that the upgrade is expected to produce',
            () => {
                const previewed = project.cli(['migrate', 'upgrade', 'preview', '--output', 'preview.json']);

                expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);
                expect(fs.existsSync(path.join(project.dir, 'preview.json'))).toBe(true);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run takes the database to v4, and reports each migration',
            () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output).toMatchObject({
                    phase: 'migrated',
                    nothingToDo: false,
                    generated: [],
                });
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(expectedParts);
                expect(ran.envelope.output.next.map((fix: { path: string[] }) => fix.path)).toEqual([
                    ['migrate', 'upgrade', 'verify'],
                ]);
                expect(ran.stderr).toContain('"type":"progress","message":"Ran V4Upgrade3Data');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds the upgrade complete',
            () => {
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify --compare passes on a correct upgrade',
            () => {
                const verified = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);

                expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);
                expect(verified.envelope.output.comparison).toMatchObject({
                    matches: true,
                    differences: [],
                });
                const codes = verified.envelope.output.findings.map((f: { code: string }) => f.code);
                expect(codes).not.toContain('counts-differ');
                expect(codes).not.toContain('counts-lost');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run and generate do nothing on the upgraded database',
            () => {
                const files = project.files();

                const ran = project.cli(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode).toBe(0);
                expect(ran.envelope.needs).toBeUndefined();
                expect(ran.envelope.output).toMatchObject({ nothingToDo: true, migrationsRan: [] });

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.envelope.output).toMatchObject({ nothingToDo: true, files: [] });
                expect(project.files()).toEqual(files);
            },
            RUN_TIMEOUT_MS,
        );

        // Keep this test last: it deletes the Orders of the upgraded database
        it(
            'verify --compare fails when rows are missing',
            async () => {
                const orders = await project.deleteOrders();
                expect(orders).toBeGreaterThan(0);
                const lost = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);

                expect(lost.exitCode).toBe(1);
                const finding = lost.envelope.output.findings.find(
                    (f: { code: string }) => f.code === 'counts-lost',
                );
                expect(finding).toMatchObject({ severity: 'blocker' });
                expect(finding.message).toMatch(
                    /channels\.after\.ordersByStore\.\S+ \d+ in the preview, none now/,
                );
            },
            RUN_TIMEOUT_MS,
        );
    });

    describe('a rolling deployment', () => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await UpgradeProject.create('rolling');
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'run --rolling keeps the v3 tables, and points at finish',
            () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run', '--rolling']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output.phase).toBe('finish-pending');
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(
                    expectedParts.filter(part => part !== '4-deferred-schema'),
                );
                expect(ran.envelope.output.next.map((fix: { path: string[] }) => fix.path)).toEqual([
                    ['migrate', 'upgrade', 'verify'],
                    ['migrate', 'upgrade', 'finish'],
                ]);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds nothing missing while the v3 tables are kept',
            () => {
                expectVerified(project, 'finish-pending');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'finish removes the v3 tables',
            () => {
                const finished = project.cliWithConsents(['migrate', 'upgrade', 'finish']);

                expect(finished.exitCode, finished.envelope.error?.message).toBe(0);
                expect(finished.envelope.output).toMatchObject({ phase: 'migrated', legacyTables: [] });
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });

    /**
     * A kill inside each kind of upgrade migration, after some of its statements: the schema
     * migrations, the data migrations and the order pricing backfill, which runs without a
     * transaction. Running the upgrade again finishes it.
     */
    describe.each([
        ...(DB === 'postgres' ? [{ part: 'timestamptz', statements: 3 }] : []),
        { part: '1-prepare', statements: 5 },
        { part: '2-schema', statements: 10 },
        { part: '3-data', statements: 40 },
        { part: 'order-pricing-backfill', statements: 5 },
    ])('a run killed inside $part', ({ part, statements }) => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await UpgradeProject.create(`fault-${part}`);
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'stops part way',
            async () => {
                const killed = project.cliWithConsents(['migrate', 'upgrade', 'run'], {
                    VENDURE_UPGRADE_FAULT: `${part}:${statements}`,
                });

                expect(killed.signal, killed.envelope.error?.message ?? killed.stderr.slice(-2000)).toBe(
                    'SIGKILL',
                );
                const executed = partsOf(
                    (await project.executedMigrations()).filter(name => name.startsWith('V4')),
                );
                expect(executed).toEqual(expectedParts.slice(0, expectedParts.indexOf(part)));
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'continues when run again',
            () => {
                const resumed = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(resumed.exitCode, resumed.envelope.error?.message).toBe(0);
                expect(resumed.envelope.output.generated).toEqual([]);
                expect(partsOf(resumed.envelope.output.migrationsRan)).toEqual(
                    expectedParts.slice(expectedParts.indexOf(part)),
                );
                // MySQL and MariaDB commit each schema statement: the schema migration is written again
                // with the statements that had not run
                if (part === '2-schema' && isServer && DB !== 'postgres') {
                    expect(resumed.envelope.output.regenerated).toMatchObject({
                        original: expect.stringMatching(/2-schema\.ts\.orig$/),
                    });
                } else {
                    expect(resumed.envelope.output.regenerated).toBeNull();
                }
                expect(resumed.envelope.output.phase).toBe('migrated');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds the upgrade complete',
            () => {
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });
});
