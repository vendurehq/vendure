/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * E2E tests of `vendure migrate upgrade generate` and `run`, on databases that real Vendure 3
 * releases wrote (tools/e2e/v3-fixtures), of the database type of `DB`. The built CLI runs in a
 * process of its own, in a v4 project whose `@vendure/core` is the repository's, as a user runs
 * it. The full upgrade runs on each release of `FULL_UPGRADE_MINORS`. The resume tests kill that
 * process inside and between the upgrade migrations of a 3.8 database with the fault hook of
 * `runMigrations()` (`VENDURE_UPGRADE_FAULT`), and run it again. With `UPGRADE_E2E_VARIANTS=true`
 * (the v3 upgrade e2e workflow), the full upgrade also runs on the variants of the fixture shop:
 * UUID ids, a Postgres schema other than `public`, and an `entityPrefix`.
 */
import {
    dropV3Fixture,
    fixtureDbOf,
    LoadedV3Fixture,
    loadV3Fixture,
    startV3Server,
    V3_FIXTURE_BUILD_TIMEOUT_MS,
    V3_FIXTURE_CUSTOM_FIELDS,
    V3_FIXTURE_VARIANTS,
    V3FixtureVariant,
    v3FixtureVariantsOf,
} from '@tools/e2e/v3-fixtures';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tablePath, tableSnapshot, TableSnapshot } from './upgrade-test-utils.js';

const CLI_DIR = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(CLI_DIR, '..');
const requireHere = createRequire(__filename);
const DB = fixtureDbOf();
/** The release of the rolling deployment and the resume tests. */
const MINOR = '3.8';
/**
 * The releases of the full upgrade: each one on SQLite and Postgres, and the releases with the
 * newest schema on MySQL and MariaDB, whose runs take longest.
 */
const FULL_UPGRADE_MINORS = DB === 'sqlite' || DB === 'postgres' ? ['3.7', '3.8', '3.9'] : ['3.8', '3.9'];
/** A full upgrade of the fixture takes a few seconds on SQLite, and up to a minute on a server. */
const RUN_TIMEOUT_MS = 5 * 60_000;
/**
 * The variants of the fixture shop whose full upgrade runs: only in the v3 upgrade e2e workflow
 * (`UPGRADE_E2E_VARIANTS=true`), which runs every database, so that a pull request's SQLite run
 * stays short.
 */
const VARIANTS = process.env.UPGRADE_E2E_VARIANTS === 'true' ? v3FixtureVariantsOf(DB) : [];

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

    static async create(name: string, minor = MINOR, variant?: V3FixtureVariant): Promise<UpgradeProject> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vendure-upgrade-${name}-`));
        const fixture = await loadV3Fixture(minor, DB, {
            name: `upgrade_run_${name}`.replace(/[-.]/g, '_'),
            sqliteDir: dir,
            sqliteDriver: 'better-sqlite3',
            variant,
        });
        const project = new UpgradeProject(dir, fixture);
        project.writeFiles();
        // The fixture's Supplier plugin is not part of this project: without its entity, its v3 join
        // table has no v4 shape, which the preflight refuses
        await project.query(async dataSource => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                const { schema, entityPrefix } = fixture.manifest.connection ?? {};
                await queryRunner.dropTable(
                    [schema, `${entityPrefix ?? ''}supplier_channels_channel`].filter(Boolean).join('.'),
                );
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
            `import { NoopLogger, UuidIdStrategy, VendureConfig } from '@vendure/core';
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
    entityOptions: upgrade.entityIdStrategy === 'uuid' ? { entityIdStrategy: new UuidIdStrategy() } : {},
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
    cli(args: string[], env: Record<string, string> = {}, cwd: string = this.dir): CliRun {
        const child = spawnSync(process.execPath, [path.join(CLI_DIR, 'dist/cli.js'), ...args, '--json'], {
            cwd,
            encoding: 'utf-8',
            env: {
                ...process.env,
                UPGRADE_E2E_CONFIG: JSON.stringify({
                    dbConnectionOptions: this.fixture.dbConnectionOptions,
                    customFields: V3_FIXTURE_CUSTOM_FIELDS,
                    // The v4 config keeps the id strategy of the v3 server
                    entityIdStrategy: this.fixture.manifest.variant
                        ? V3_FIXTURE_VARIANTS[this.fixture.manifest.variant].entityIdStrategy
                        : undefined,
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
            const table = tablePath(dataSource, 'order');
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

    /** The tables of the database. See {@link tableSnapshot}. */
    snapshot(): Promise<TableSnapshot> {
        return this.query(dataSource => tableSnapshot(dataSource, DB));
    }

    async executedMigrations(): Promise<string[]> {
        return this.query(async dataSource => {
            const rows: Array<{ name: string }> = await dataSource.query(
                `SELECT ${dataSource.driver.escape('name')} AS ${dataSource.driver.escape('name')} FROM ${tablePath(dataSource, 'migrations', { prefixed: false })}`,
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

describe(`vendure migrate upgrade generate and run (${DB})`, () => {
    describe.each(FULL_UPGRADE_MINORS)('a full upgrade of a Vendure %s database', minor => {
        let project: UpgradeProject;
        let upgraded: TableSnapshot;

        beforeAll(async () => {
            project = await UpgradeProject.create(`full-${minor}`, minor);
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
            'preview saves the counts that the upgrade is expected to produce, and changes nothing',
            async () => {
                const before = await project.snapshot();
                const previewed = project.cli(['migrate', 'upgrade', 'preview', '--out', 'preview.json']);

                expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);
                expect(fs.existsSync(path.join(project.dir, 'preview.json'))).toBe(true);

                // The paths of --out are relative to where the CLI started, not to the project.
                const parent = path.dirname(project.dir);
                const name = path.basename(project.dir);
                const fromParent = project.cli(
                    ['migrate', 'upgrade', 'preview', '--project', name, '--out', `${name}/again.json`],
                    {},
                    parent,
                );
                expect(fromParent.exitCode, fromParent.envelope.error?.message).toBe(0);
                expect(fs.existsSync(path.join(project.dir, 'again.json'))).toBe(true);
                expect(fs.existsSync(path.join(project.dir, name))).toBe(false);
                expect(await project.snapshot()).toEqual(before);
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

        // The path of --compare is relative to where the CLI started, not to the project.
        it(
            'verify --compare takes its path from the folder above the project',
            () => {
                const parent = path.dirname(project.dir);
                const name = path.basename(project.dir);

                const verified = project.cli(
                    ['migrate', 'upgrade', 'verify', '--project', name, '--compare', `${name}/preview.json`],
                    {},
                    parent,
                );
                expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);
                expect(verified.envelope.output.comparison).toMatchObject({ matches: true });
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
            async () => {
                const files = project.files();
                upgraded = await project.snapshot();

                const ran = project.cli(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode).toBe(0);
                expect(ran.envelope.needs).toBeUndefined();
                expect(ran.envelope.output).toMatchObject({ nothingToDo: true, migrationsRan: [] });

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.envelope.output).toMatchObject({ nothingToDo: true, files: [] });
                expect(project.files()).toEqual(files);
                expect(await project.snapshot()).toEqual(upgraded);
            },
            RUN_TIMEOUT_MS,
        );

        // The down() of each upgrade migration: the constraints of the order pricing columns are
        // reverted, the backfill only loses its record (it overwrote v3 values, so its down() does
        // nothing), and the files of the Channels refuse, as their data cannot be migrated back
        it(
            'migrate revert makes the order pricing columns nullable again, and removes the record of the backfill',
            async () => {
                for (const part of ['order-pricing-constraints', 'order-pricing-backfill']) {
                    const reverted = project.cliWithConsents(['migrate', 'revert']);

                    expect(reverted.exitCode, reverted.envelope.error?.message).toBe(0);
                    expect(reverted.envelope.output.reverted).toBe(true);
                    expect(partsOf([reverted.envelope.output.migration])).toEqual([part]);
                }
                // The order line columns that the constraints made NOT NULL are nullable again, and
                // on 3.9 the quote columns that they dropped come back, empty
                const before = upgraded.order_line.columns;
                const after = (await project.snapshot()).order_line.columns;
                const changed = after.filter(column => !before.includes(column));
                expect(changed.every(column => column.endsWith(' null'))).toBe(true);
                const madeNullable = changed.filter(column => before.includes(column.replace(/ null$/, '')));
                expect(madeNullable.length).toBeGreaterThan(0);
                expect(madeNullable.map(column => column.replace(/ null$/, ''))).toEqual(
                    before.filter(column => !after.includes(column)),
                );
                const restored = changed.filter(column => !madeNullable.includes(column));
                expect(restored.map(column => column.split(' ')[0])).toEqual(
                    minor === '3.9' ? ['quotedLinePrice', 'quotedQuantity'] : [],
                );
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'migrate revert refuses to revert the upgrade of the Channels',
            async () => {
                const refused = project.cliWithConsents(['migrate', 'revert']);

                expect(refused.exitCode).toBe(1);
                expect(refused.envelope.error).toMatchObject({ code: 'migrate.revert-failed' });
                expect(refused.envelope.error!.message).toContain('Restore the backup');
                expect(partsOf((await project.executedMigrations()).filter(n => n.startsWith('V4')))).toEqual(
                    expectedParts.slice(0, -2),
                );
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run applies the reverted migrations again',
            async () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(expectedParts.slice(-2));
                expect(await project.snapshot()).toEqual(upgraded);
                expectVerified(project, 'migrated');
                // The second backfill changed no count of the preview
                const compared = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);
                expect(compared.exitCode, JSON.stringify(compared.envelope.output?.findings)).toBe(0);
                expect(compared.envelope.output.comparison).toMatchObject({ matches: true, differences: [] });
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

    /**
     * A v3 shop with UUID ids, its tables in a Postgres schema other than `public`, or with an
     * `entityPrefix`: the upgrade must find and change its tables as it does those of the base
     * fixture.
     */
    describe.each(VARIANTS)('a full upgrade of the %s variant', variant => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await UpgradeProject.create(`variant-${variant}`, MINOR, variant);
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'generate and run take the database to v4',
            () => {
                const previewed = project.cli(['migrate', 'upgrade', 'preview', '--out', 'preview.json']);
                expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.exitCode, generated.envelope.error?.message).toBe(0);
                // Each id column that the upgrade converts is matched, none is dropped and added again
                expect(generated.envelope.output.findings.map((f: { code: string }) => f.code)).not.toContain(
                    'id-column-recreated',
                );

                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output.phase).toBe('migrated');
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(expectedParts);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds the upgrade complete, with the counts of the preview',
            () => {
                expectVerified(project, 'migrated');
                const compared = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);
                expect(compared.exitCode, JSON.stringify(compared.envelope.output?.findings)).toBe(0);
                expect(compared.envelope.output.comparison).toMatchObject({ matches: true, differences: [] });
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run and generate do nothing on the upgraded database',
            async () => {
                const files = project.files();
                const upgraded = await project.snapshot();

                const ran = project.cli(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output).toMatchObject({ nothingToDo: true, migrationsRan: [] });

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.envelope.output).toMatchObject({ nothingToDo: true, files: [] });
                expect(project.files()).toEqual(files);
                expect(await project.snapshot()).toEqual(upgraded);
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

        // What a rolling deployment promises: until finish, a v3 server serves anonymous catalog
        // reads and search. Writes by v3 servers are not supported, so they are not tested
        it(
            'a v3 server on the database serves anonymous catalog reads and search',
            async () => {
                const server = await startV3Server(MINOR, project.fixture.dbConnectionOptions);
                try {
                    const shop = async (query: string) => {
                        const response = await fetch(`${server.url}/shop-api`, {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ query }),
                        });
                        const body = (await response.json()) as { data?: any; errors?: unknown[] };
                        expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
                        return body.data;
                    };
                    const { products } = await shop(
                        '{ products(options: { take: 100 }) { totalItems items { slug variants { sku priceWithTax } } } }',
                    );
                    expect(products.items.length).toBeGreaterThan(0);
                    const { slug } = products.items[0];
                    const { product } = await shop(`{ product(slug: "${slug}") { slug name } }`);
                    expect(product.slug).toBe(slug);
                    const { search } = await shop(
                        '{ search(input: { term: "mug", groupByProduct: true }) { totalItems items { slug } } }',
                    );
                    expect(search.totalItems).toBeGreaterThan(0);
                } finally {
                    await server.stop();
                }
            },
            V3_FIXTURE_BUILD_TIMEOUT_MS,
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
     * transaction. A kill after 0 statements stops the run between two migrations, and the
     * schema migration is also killed after its first statement. Running the upgrade again
     * finishes it, with the counts that the preview gave before the first run.
     */
    describe.each([
        ...(DB === 'postgres' ? [{ part: 'timestamptz', statements: 3 }] : []),
        { part: '1-prepare', statements: 5 },
        { part: '2-schema', statements: 1 },
        { part: '2-schema', statements: 10 },
        { part: '3-data', statements: 40 },
        { part: '4-deferred-schema', statements: 0 },
        { part: 'order-pricing-backfill', statements: 5 },
        { part: 'order-pricing-constraints', statements: 1 },
    ])('a run killed inside $part after $statements statements', ({ part, statements }) => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await UpgradeProject.create(`fault-${part}-${statements}`);
            const previewed = project.cli(['migrate', 'upgrade', 'preview', '--out', 'preview.json']);
            expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);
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
            'verify finds the upgrade complete, with the counts of the preview',
            () => {
                expectVerified(project, 'migrated');
                const compared = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);
                expect(compared.exitCode, JSON.stringify(compared.envelope.output?.findings)).toBe(0);
                expect(compared.envelope.output.comparison).toMatchObject({ matches: true, differences: [] });
            },
            RUN_TIMEOUT_MS,
        );
    });

    // The down() of the timestamptz conversion, which runs before the migrations of the Channels:
    // a run stopped after it can be reverted
    describe.runIf(DB === 'postgres')('the timestamptz conversion reverted', () => {
        let project: UpgradeProject;
        let v3: TableSnapshot;

        beforeAll(async () => {
            project = await UpgradeProject.create('revert-timestamptz');
            v3 = await project.snapshot();
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'migrate revert gives the date columns back their v3 type',
            async () => {
                const killed = project.cliWithConsents(['migrate', 'upgrade', 'run'], {
                    VENDURE_UPGRADE_FAULT: '1-prepare:0',
                });
                expect(killed.signal).toBe('SIGKILL');
                expect((await project.snapshot()).order).not.toEqual(v3.order);

                const reverted = project.cliWithConsents(['migrate', 'revert']);

                expect(reverted.exitCode, reverted.envelope.error?.message).toBe(0);
                expect(partsOf([reverted.envelope.output.migration])).toEqual(['timestamptz']);
                expect(await project.snapshot()).toEqual(v3);
            },
            RUN_TIMEOUT_MS,
        );
    });
});
