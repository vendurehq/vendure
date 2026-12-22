/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * E2E tests of the upgrade steps that plugin packages declare in `vendure.upgrade.steps` of their
 * package.json, on databases that a real Vendure 3.8 release wrote (tools/e2e/v3-fixtures), of the
 * database type of `DB`. The project has a test plugin package with a step of each phase and a
 * preview. A second test plugin package owns the fixture's `Supplier` entity, and declares its v4
 * shape in `vendure.upgrade.entities`. The built CLI runs in a process of its own, as a user runs it.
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
const RUN_TIMEOUT_MS = 5 * 60_000;
const PLUGIN = 'upgrade-steps-test-plugin';
/** The test plugin package that owns the fixture's `Supplier` entity, which was ChannelAware in v3. */
const ENTITIES_PLUGIN = 'upgrade-entities-test-plugin';
/** The environment variable that makes the after-channels step fail, after it has written its row. */
const FAIL_ENV = 'UPGRADE_STEPS_TEST_FAIL';

/**
 * The module of the test plugin's upgrade steps. Each step records that it ran in a table of its
 * own, once, whatever how often it runs: a run that stops part way runs it again. It reads a v3
 * column before the schema, the Stores after the Channels and the v3 Channels before they are
 * removed, so a step in the wrong place fails.
 */
const PLUGIN_MODULE = `
const TABLE = 'test_upgrade_step';

async function record(queryRunner, id, value) {
    await queryRunner.query(
        'CREATE TABLE IF NOT EXISTS ' + TABLE + ' (id varchar(64) PRIMARY KEY, value varchar(255) NOT NULL)',
    );
    const [{ n }] = await queryRunner.query("SELECT COUNT(*) AS n FROM " + TABLE + " WHERE id = '" + id + "'");
    if (Number(n) === 0) {
        await queryRunner.query("INSERT INTO " + TABLE + " (id, value) VALUES ('" + id + "', '" + value + "')");
    }
}

async function count(queryRunner, sql) {
    const [{ n }] = await queryRunner.query(sql);
    return Number(n);
}

const q = (queryRunner, name) => queryRunner.connection.driver.escape(name);

exports.copySellerLines = async function (queryRunner, options) {
    // The v3 column that the schema of the upgrade drops
    const lines = await count(
        queryRunner,
        'SELECT COUNT(*) AS n FROM ' + q(queryRunner, 'order_line') + ' WHERE ' + q(queryRunner, 'sellerChannelId') + ' IS NOT NULL',
    );
    await record(queryRunner, 'before-schema', options.label + ':' + lines);
};

exports.recordStores = async function (queryRunner, options) {
    const stores = await count(queryRunner, 'SELECT COUNT(*) AS n FROM ' + q(queryRunner, 'store'));
    await record(queryRunner, 'after-channels', String(stores));
    if (process.env.${FAIL_ENV} === 'after-channels') {
        throw new Error('The after-channels step of the test plugin failed on purpose');
    }
};

exports.previewRecordStores = async function (queryRunner, options = {}) {
    const channels = await count(queryRunner, 'SELECT COUNT(*) AS n FROM ' + q(queryRunner, 'channel'));
    return {
        summary: 'Records the Stores of ' + channels + ' Channels',
        findings: options.confirmed
            ? []
            : [{ code: 'confirm', severity: 'decision', message: 'Confirm the test step' }],
    };
};

exports.recordLegacyChannels = async function (queryRunner) {
    const channels = await count(queryRunner, 'SELECT COUNT(*) AS n FROM ' + q(queryRunner, 'channel'));
    await record(queryRunner, 'finish', String(channels));
};
`;

const PLUGIN_TYPES = `import type { QueryRunner } from 'typeorm';
export declare function copySellerLines(queryRunner: QueryRunner, options: { label: string }): Promise<void>;
export declare function recordStores(queryRunner: QueryRunner, options: { confirmed?: boolean }): Promise<void>;
export declare function recordLegacyChannels(queryRunner: QueryRunner): Promise<void>;
`;

/** The v4 shapes of the fixture's `Supplier` entity that the entities test plugin can declare. */
type SupplierShape = 'Owned' | 'StoreRecord';

/** The decorator of `@vendure/core` that adds the columns of each shape. */
const SUPPLIER_COLUMNS: Record<SupplierShape, string> = {
    Owned: 'OwnedColumns',
    StoreRecord: 'StoreRecordColumns',
};

/**
 * The v4 `Supplier` entity of the entities test plugin, of the given shape, where the v3 one was
 * in Channels. It takes TypeORM from `@vendure/core`, so that its decorators reach the metadata
 * that core reads.
 */
const entitiesPluginModule = (shape: SupplierShape) => `
const core = require('@vendure/core');
const typeorm = require(require.resolve('typeorm', { paths: [require.resolve('@vendure/core')] }));

class Supplier extends core.VendureEntity {
    constructor(input) {
        super(input);
    }
}
typeorm.Column({ type: 'varchar' })(Supplier.prototype, 'name');
typeorm.Column({ type: 'varchar' })(Supplier.prototype, 'code');
typeorm.Entity()(Supplier);
core.${SUPPLIER_COLUMNS[shape]}()(Supplier);

class SupplierPlugin {}
core.VendurePlugin({ imports: [core.PluginCommonModule], entities: [Supplier] })(SupplierPlugin);

exports.Supplier = Supplier;
exports.SupplierPlugin = SupplierPlugin;
`;

/** The folder of an installed package, whose `exports` may not include its package.json. */
function packageDir(name: string): string {
    let dir = path.dirname(requireHere.resolve(name));
    while (
        !fs.existsSync(path.join(dir, 'package.json')) ||
        JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).name !== name
    ) {
        dir = path.dirname(dir);
    }
    return dir;
}

interface CliRun {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    envelope: {
        status?: string;
        output?: any;
        error?: { code: string; message: string };
        needs?: Array<{ kind: string; consent?: string; digest?: string; code?: string }>;
    };
    stderr: string;
}

/** A v4 project around a copy of the fixture, with the test plugin package installed. */
class PluginStepsProject {
    private constructor(
        readonly dir: string,
        readonly fixture: LoadedV3Fixture,
        readonly supplierShape: SupplierShape | undefined,
        /** Whether the config has the plugin of the entities test plugin package. */
        readonly supplierPluginInConfig: boolean,
    ) {}

    get withEntitiesPlugin(): boolean {
        return this.supplierShape !== undefined;
    }

    get supplierInConfig(): boolean {
        return this.withEntitiesPlugin && this.supplierPluginInConfig;
    }

    /**
     * With `entitiesPlugin`, the project has the test plugin package that owns the fixture's
     * Supplier entity, and declares it of that shape. Without it, the fixture's Supplier join
     * table is dropped. With `inConfig: false`, the package is a dependency whose plugin the config
     * does not have.
     */
    static async create(
        name: string,
        { entitiesPlugin, inConfig = true }: { entitiesPlugin?: SupplierShape; inConfig?: boolean } = {},
    ): Promise<PluginStepsProject> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vendure-upgrade-steps-${name}-`));
        const fixture = await loadV3Fixture(MINOR, DB, {
            name: `upgrade_steps_${name}`.replace(/-/g, '_'),
            sqliteDir: dir,
            sqliteDriver: 'better-sqlite3',
        });
        const project = new PluginStepsProject(dir, fixture, entitiesPlugin, inConfig);
        project.writeFiles();
        if (entitiesPlugin) {
            return project;
        }
        // The fixture's Supplier plugin is not part of this project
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
        const plugin = path.join(modules, PLUGIN);
        fs.mkdirSync(plugin);
        this.write(`node_modules/${PLUGIN}/package.json`, {
            name: PLUGIN,
            version: '1.0.0',
            main: 'index.js',
            types: 'index.d.ts',
            vendure: {
                upgrade: {
                    steps: [
                        {
                            phase: 'before-schema',
                            import: PLUGIN,
                            export: 'copySellerLines',
                            options: { label: 'lines' },
                            description: 'Counts the order lines of the seller Channels',
                        },
                        {
                            phase: 'after-channels',
                            import: PLUGIN,
                            export: 'recordStores',
                            preview: 'previewRecordStores',
                        },
                        { phase: 'finish', import: PLUGIN, export: 'recordLegacyChannels' },
                    ],
                },
            },
        });
        fs.writeFileSync(path.join(plugin, 'index.js'), PLUGIN_MODULE);
        fs.writeFileSync(path.join(plugin, 'index.d.ts'), PLUGIN_TYPES);
        if (this.withEntitiesPlugin) {
            fs.mkdirSync(path.join(modules, ENTITIES_PLUGIN));
            this.write(`node_modules/${ENTITIES_PLUGIN}/package.json`, {
                name: ENTITIES_PLUGIN,
                version: '2.0.0',
                main: 'index.js',
                types: 'index.d.ts',
                vendure: { upgrade: { entities: { Supplier: this.supplierShape } } },
            });
            fs.writeFileSync(
                path.join(modules, ENTITIES_PLUGIN, 'index.js'),
                entitiesPluginModule(this.supplierShape!),
            );
            fs.writeFileSync(
                path.join(modules, ENTITIES_PLUGIN, 'index.d.ts'),
                'export declare class Supplier {}\nexport declare class SupplierPlugin {}\n',
            );
        }
        this.write('package.json', {
            name: 'v4-shop',
            private: true,
            dependencies: {
                '@vendure/core': '4.0.0',
                [PLUGIN]: '1.0.0',
                ...(this.withEntitiesPlugin ? { [ENTITIES_PLUGIN]: '2.0.0' } : {}),
            },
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
${this.supplierInConfig ? `import { SupplierPlugin } from '${ENTITIES_PLUGIN}';\n` : ''}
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
    plugins: [${this.supplierInConfig ? 'SupplierPlugin' : ''}],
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
        this.writeDecisions({});
    }

    writeDecisions(extra: object) {
        this.write('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            sellerChannels: { 'bobs-parts': 'seller', 'alices-wares': 'seller-and-store' },
            customerPools: 'shared',
            ...extra,
        });
    }

    private write(file: string, content: object) {
        fs.writeFileSync(path.join(this.dir, file), `${JSON.stringify(content, null, 2)}\n`);
    }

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

    /** Runs a command, and gives each consent it asks for, as a caller that agreed would. */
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

    async upgradeMigrationsRan(): Promise<string[]> {
        return this.query(async dataSource => {
            const name = dataSource.driver.escape('name');
            const rows: Array<{ name: string }> = await dataSource.query(
                `SELECT ${name} AS ${name} FROM ${dataSource.driver.escape('migrations')} ORDER BY ${dataSource.driver.escape('id')}`,
            );
            return rows.map(row => row.name).filter(n => n.startsWith('V4Upgrade'));
        });
    }

    /** The rows that the steps of the test plugin wrote, by step. */
    async stepRows(): Promise<Record<string, string>> {
        return this.query(async dataSource => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                if (!(await queryRunner.hasTable('test_upgrade_step'))) {
                    return {};
                }
                const rows: Array<{ id: string; value: string }> = await dataSource.query(
                    'SELECT id, value FROM test_upgrade_step',
                );
                return Object.fromEntries(rows.map(row => [row.id, row.value]));
            } finally {
                await queryRunner.release();
            }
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

/** The part of each upgrade migration, such as `2-schema`. */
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
    '0-prepare',
    ...(DB === 'postgres' ? ['timestamptz'] : []),
    '1-prepare',
    '2-schema',
    '3-data',
    '4-deferred-schema',
    'order-pricing-backfill',
    'order-pricing-constraints',
];

function expectVerified(project: PluginStepsProject, phase: 'migrated' | 'finish-pending') {
    const verified = project.cli(['migrate', 'upgrade', 'verify']);
    expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);
    expect(verified.envelope.output).toMatchObject({ phase, schemaChanges: [], dataMigrations: [] });
}

describe(`the upgrade steps of a plugin, on a Vendure ${MINOR} database (${DB})`, () => {
    describe('an upgrade that fails inside the steps, and continues', () => {
        let project: PluginStepsProject;

        beforeAll(async () => {
            project = await PluginStepsProject.create('resume');
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'preview runs the preview of a step, and needs the decision it asks for',
            () => {
                const open = project.cli(['migrate', 'upgrade', 'preview']);

                expect(open.envelope.status, open.envelope.error?.message).toBe('incomplete');
                expect(open.envelope.needs?.map(need => need.code)).toEqual([`${PLUGIN}:confirm`]);
                const steps = open.envelope.output.previews.pluginSteps;
                expect(steps.map((s: { export: string; phase: string }) => [s.phase, s.export])).toEqual([
                    ['before-schema', 'copySellerLines'],
                    ['after-channels', 'recordStores'],
                    ['finish', 'recordLegacyChannels'],
                ]);
                expect(steps[1].summary).toMatch(/^Records the Stores of \d+ Channels$/);

                project.writeDecisions({ pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } });
                const answered = project.cli(['migrate', 'upgrade', 'preview']);

                expect(answered.exitCode, JSON.stringify(answered.envelope.output?.findings)).toBe(0);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'status lists the steps, and generate writes the 0-prepare migration alone',
            () => {
                const status = project.cli(['migrate', 'upgrade', 'status']);
                expect(status.envelope.output.phase).toBe('v3');
                expect(status.envelope.output.steps[0]).toEqual({
                    step: 'plugin-steps-before-schema',
                    state: 'pending',
                });
                expect(status.envelope.output.upgradeSteps).toHaveLength(3);

                const generated = project.cli(['migrate', 'upgrade', 'generate']);

                expect(generated.exitCode, generated.envelope.error?.message).toBe(0);
                const files = generated.envelope.output.files.map((f: string) => path.basename(f));
                expect(files).toEqual([expect.stringMatching(/^\d+-v4-upgrade-0-prepare\.ts$/)]);
                const content = fs.readFileSync(generated.envelope.output.files[0], 'utf-8');
                expect(content).toContain(`import { copySellerLines } from "${PLUGIN}";`);
                expect(content).toContain('await copySellerLines(queryRunner, {');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'a run killed inside the 0-prepare migration leaves it unrecorded',
            async () => {
                const killed = project.cliWithConsents(['migrate', 'upgrade', 'run'], {
                    VENDURE_UPGRADE_FAULT: '0-prepare:2',
                });

                expect(killed.signal, killed.envelope.error?.message ?? killed.stderr.slice(-2000)).toBe(
                    'SIGKILL',
                );
                expect(await project.upgradeMigrationsRan()).toEqual([]);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'the next run continues, and stops where the after-channels step fails',
            async () => {
                const failed = project.cliWithConsents(['migrate', 'upgrade', 'run'], {
                    [FAIL_ENV]: 'after-channels',
                });

                expect(failed.envelope.error?.code, failed.stderr.slice(-2000)).toBe(
                    'migrate.upgrade-run-failed',
                );
                expect(failed.envelope.error?.message).toContain('failed on purpose');
                const ran = partsOf(await project.upgradeMigrationsRan());
                expect(ran).toEqual(expectedParts.slice(0, expectedParts.indexOf('3-data')));
                const rows = await project.stepRows();
                expect(rows['before-schema']).toMatch(/^lines:\d+$/);
                // The 3-data migration rolled back, with the row of the step. MySQL and MariaDB may
                // have committed part of it, which the step skips when it runs again.
                if (DB === 'sqlite' || DB === 'postgres') {
                    expect(rows['after-channels']).toBeUndefined();
                } else if (rows['after-channels'] !== undefined) {
                    // What MySQL and MariaDB committed holds the real count of Stores, not a partial row
                    expect(Number(rows['after-channels'])).toBeGreaterThan(0);
                }
                // The steps after it, and the migrations that record them, did not run on any database
                expect(Object.keys(rows).filter(id => id !== 'after-channels')).toEqual(['before-schema']);

                const status = project.cli(['migrate', 'upgrade', 'status']);
                expect(status.envelope.output.phase).toBe('in-progress');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'the next run finishes the upgrade, and each step ran once in its place',
            async () => {
                const resumed = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(resumed.exitCode, resumed.envelope.error?.message).toBe(0);
                expect(resumed.envelope.output.generated).toEqual([]);
                expect(partsOf(resumed.envelope.output.migrationsRan)).toEqual(
                    expectedParts.slice(expectedParts.indexOf('3-data')),
                );
                expect(resumed.envelope.output.phase).toBe('migrated');
                const rows = await project.stepRows();
                expect(Object.keys(rows).sort()).toEqual(['after-channels', 'before-schema', 'finish']);
                expect(Number(rows['after-channels'])).toBeGreaterThan(0);
                expect(Number(rows.finish)).toBeGreaterThan(0);
                const data = fs.readFileSync(
                    path.join(
                        project.dir,
                        'migrations',
                        project.files().find(f => f.endsWith('-3-data.ts'))!,
                    ),
                    'utf-8',
                );
                expect(data).toContain('"confirmed": true');
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });

    describe('a rolling deployment', () => {
        let project: PluginStepsProject;

        beforeAll(async () => {
            project = await PluginStepsProject.create('rolling');
            project.writeDecisions({ pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } });
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'run --rolling runs the steps up to the Channels in one run, and finish runs the finish step',
            async () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run', '--rolling']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output.phase).toBe('finish-pending');
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(
                    expectedParts.filter(part => part !== '4-deferred-schema'),
                );
                expect(Object.keys(await project.stepRows()).sort()).toEqual([
                    'after-channels',
                    'before-schema',
                ]);

                const finished = project.cliWithConsents(['migrate', 'upgrade', 'finish']);

                expect(finished.exitCode, finished.envelope.error?.message).toBe(0);
                expect(finished.envelope.output).toMatchObject({ phase: 'migrated', legacyTables: [] });
                expect(Number((await project.stepRows()).finish)).toBeGreaterThan(0);
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });

    describe('a plugin package that declares the v4 shape of its ChannelAware entity', () => {
        let project: PluginStepsProject;

        beforeAll(async () => {
            project = await PluginStepsProject.create('entities', { entitiesPlugin: 'Owned' });
            project.writeDecisions({ pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } });
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'status and preview take the shape of the package, so the join table needs no mapping',
            () => {
                const supplier = {
                    entity: 'Supplier',
                    shape: 'Owned',
                    channelJoinTable: 'supplier_channels_channel',
                    source: 'package',
                    package: ENTITIES_PLUGIN,
                    version: '2.0.0',
                };
                const status = project.cli(['migrate', 'upgrade', 'status']);

                expect(status.exitCode, JSON.stringify(status.envelope.output?.findings)).toBe(0);
                expect(status.envelope.output.pluginEntities).toEqual([supplier]);
                expect(status.envelope.output.findings.map((f: { code: string }) => f.code)).not.toContain(
                    'entities-mapping-missing',
                );

                const preview = project.cli(['migrate', 'upgrade', 'preview']);
                expect(preview.exitCode, JSON.stringify(preview.envelope.output?.findings)).toBe(0);
                expect(preview.envelope.output.pluginEntities).toEqual([supplier]);

                // The project's own mapping wins, and the preflight says so
                project.writeDecisions({
                    pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } },
                    entities: { Supplier: 'StoreAware' },
                });
                const overridden = project.cli(['migrate', 'upgrade', 'status']);
                expect(overridden.envelope.output.pluginEntities).toEqual([
                    {
                        entity: 'Supplier',
                        shape: 'StoreAware',
                        channelJoinTable: 'supplier_channels_channel',
                        source: 'project',
                    },
                ]);
                expect(overridden.envelope.output.findings).toContainEqual(
                    expect.objectContaining({ code: 'entities-package-overridden', severity: 'info' }),
                );
                project.writeDecisions({ pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } });
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'generate refuses an entity that a package declares and the config does not have, and writes nothing',
            () => {
                const file = path.join(project.dir, 'node_modules', ENTITIES_PLUGIN, 'package.json');
                const original = fs.readFileSync(file, 'utf-8');
                const declared = JSON.parse(original);
                declared.vendure.upgrade.entities.Warehouse = 'StoreRecord';
                fs.writeFileSync(file, JSON.stringify(declared));
                try {
                    const generated = project.cli(['migrate', 'upgrade', 'generate']);

                    expect(generated.envelope.error?.code).toBe('migrate.upgrade-generate-failed');
                    expect(generated.envelope.error?.message).toContain(
                        `Warehouse (declared by ${ENTITIES_PLUGIN} in "vendure.upgrade.entities"`,
                    );
                    expect(project.files().filter(f => /v4-upgrade/.test(f))).toEqual([]);
                } finally {
                    fs.writeFileSync(file, original);
                }
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run migrates the rows of the entity from its v3 join table, and drops the table',
            async () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(ran.exitCode, ran.envelope.error?.message ?? ran.stderr.slice(-2000)).toBe(0);
                expect(ran.envelope.output.phase).toBe('migrated');
                const data = fs.readFileSync(
                    path.join(
                        project.dir,
                        'migrations',
                        project.files().find(f => f.endsWith('-3-data.ts'))!,
                    ),
                    'utf-8',
                );
                expect(data).toContain(`"Supplier": "Owned", // ${ENTITIES_PLUGIN}`);

                const acme = project.fixture.manifest.channels.find(c => c.code === 'acme')!;
                const { suppliers, joinTableLeft } = await project.query(async dataSource => {
                    const queryRunner = dataSource.createQueryRunner();
                    try {
                        const q = (name: string) => dataSource.driver.escape(name);
                        const rows: Array<{ code: string; ownerStoreId: unknown; ownerSellerId: unknown }> =
                            await dataSource.query(
                                `SELECT ${q('code')} AS ${q('code')}, ${q('ownerStoreId')} AS ${q('ownerStoreId')}, ` +
                                    `${q('ownerSellerId')} AS ${q('ownerSellerId')} FROM ${q('supplier')}`,
                            );
                        return {
                            suppliers: Object.fromEntries(rows.map(row => [row.code, row])),
                            joinTableLeft: await queryRunner.hasTable('supplier_channels_channel'),
                        };
                    } finally {
                        await queryRunner.release();
                    }
                });
                // In the default Channel and acme: owned by the Store of acme
                expect(String(suppliers['acme-supplies'].ownerStoreId)).toBe(String(acme.id));
                expect(suppliers['acme-supplies'].ownerSellerId).toBeNull();
                // In three Channels: global
                expect(suppliers['global-goods'].ownerStoreId).toBeNull();
                expect(suppliers['global-goods'].ownerSellerId).toBeNull();
                // In the Channel of a pure Seller: owned by the Seller
                expect(suppliers['bobs-sourcing'].ownerStoreId).toBeNull();
                expect(suppliers['bobs-sourcing'].ownerSellerId).not.toBeNull();
                expect(joinTableLeft).toBe(false);
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });
    describe('a plugin package whose entity the project skips, as the config does not have its plugin', () => {
        let project: PluginStepsProject;
        const decided = { pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } };

        /** The rows of the Supplier join table, and whether the supplier table is left. */
        async function readSupplierTables() {
            return project.query(async dataSource => {
                const queryRunner = dataSource.createQueryRunner();
                try {
                    const q = (name: string) => dataSource.driver.escape(name);
                    const [{ n }]: Array<{ n: unknown }> = await dataSource.query(
                        `SELECT COUNT(*) AS ${q('n')} FROM ${q('supplier_channels_channel')}`,
                    );
                    return { joinRows: Number(n), supplierLeft: await queryRunner.hasTable('supplier') };
                } finally {
                    await queryRunner.release();
                }
            });
        }

        let joinRowsBefore: number;

        beforeAll(async () => {
            project = await PluginStepsProject.create('skip-entity', {
                entitiesPlugin: 'Owned',
                inConfig: false,
            });
            project.writeDecisions(decided);
            joinRowsBefore = (await readSupplierTables()).joinRows;
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        });

        it(
            'generate refuses the entity until the project skips it, and names the way out',
            () => {
                const generated = project.cli(['migrate', 'upgrade', 'generate']);

                expect(generated.envelope.error?.code).toBe('migrate.upgrade-generate-failed');
                expect(generated.envelope.error?.message).toContain(
                    `Supplier (declared by ${ENTITIES_PLUGIN} in "vendure.upgrade.entities"`,
                );
                expect(generated.envelope.error?.message).toContain('set it to "Skip"');
                expect(project.files().filter(f => /v4-upgrade/.test(f))).toEqual([]);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'status and preview show the entity as skipped, with the package that declares it',
            () => {
                project.writeDecisions({ ...decided, entities: { Supplier: 'Skip' } });
                const supplier = {
                    entity: 'Supplier',
                    shape: 'Skip',
                    channelJoinTable: 'supplier_channels_channel',
                    source: 'project',
                    package: ENTITIES_PLUGIN,
                    version: '2.0.0',
                };
                const status = project.cli(['migrate', 'upgrade', 'status']);

                expect(status.exitCode, JSON.stringify(status.envelope.output?.findings)).toBe(0);
                expect(status.envelope.output.pluginEntities).toEqual([supplier]);
                const codes = status.envelope.output.findings.map((f: { code: string }) => f.code);
                expect(codes).toContain('entities-skipped');
                expect(codes).not.toContain('entities-mapping-missing');
                expect(codes).not.toContain('entities-package-overridden');

                const preview = project.cli(['migrate', 'upgrade', 'preview']);
                expect(preview.exitCode, JSON.stringify(preview.envelope.output?.findings)).toBe(0);
                expect(preview.envelope.output.pluginEntities).toEqual([supplier]);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run upgrades the database, and leaves the join table of the entity and its rows as they are',
            async () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(ran.exitCode, ran.envelope.error?.message ?? ran.stderr.slice(-2000)).toBe(0);
                expect(ran.envelope.output.phase).toBe('migrated');
                const data = fs.readFileSync(
                    path.join(
                        project.dir,
                        'migrations',
                        project.files().find(f => f.endsWith('-3-data.ts'))!,
                    ),
                    'utf-8',
                );
                expect(data).toContain(
                    '"Supplier": "Skip", // Skipped: its v3 Channels join table and rows are left as they are. ' +
                        `Declared by ${ENTITIES_PLUGIN}`,
                );
                expect(await readSupplierTables()).toEqual({ joinRows: joinRowsBefore, supplierLeft: true });
                expect(joinRowsBefore).toBeGreaterThan(0);
                // Only the foreign key to channel was dropped, so the channel table could go
                const { channelLeft, foreignKeys } = await project.query(async dataSource => {
                    const queryRunner = dataSource.createQueryRunner();
                    try {
                        return {
                            channelLeft: await queryRunner.hasTable('channel'),
                            foreignKeys: (await queryRunner.getTable(
                                'supplier_channels_channel',
                            ))!.foreignKeys.map(fk => fk.referencedTableName.split('.').pop()),
                        };
                    } finally {
                        await queryRunner.release();
                    }
                });
                expect(channelLeft).toBe(false);
                expect(foreignKeys).not.toContain('channel');
                expectVerified(project, 'migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });

    describe('a plugin package that declares its ChannelAware entity a StoreRecord', () => {
        /** The Store of each Supplier, whether `supplier.storeId` is nullable, and whether the v3 join table is left. */
        async function readSuppliers(project: PluginStepsProject) {
            return project.query(async dataSource => {
                const queryRunner = dataSource.createQueryRunner();
                try {
                    const q = (name: string) => dataSource.driver.escape(name);
                    const rows: Array<{ code: string; storeId: unknown }> = await dataSource.query(
                        `SELECT ${q('code')} AS ${q('code')}, ${q('storeId')} AS ${q('storeId')} FROM ${q('supplier')}`,
                    );
                    const table = await queryRunner.getTable('supplier');
                    return {
                        stores: Object.fromEntries(rows.map(row => [row.code, row.storeId])),
                        nullable: table?.findColumnByName('storeId')?.isNullable,
                        joinTableLeft: await queryRunner.hasTable('supplier_channels_channel'),
                    };
                } finally {
                    await queryRunner.release();
                }
            });
        }

        describe('each row in one Channel', () => {
            let project: PluginStepsProject;

            beforeAll(async () => {
                project = await PluginStepsProject.create('store-record', { entitiesPlugin: 'StoreRecord' });
                project.writeDecisions({ pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } });
                // A StoreRecord row has one Store: global-goods keeps only its first Channel
                await project.query(async dataSource => {
                    const q = (name: string) => dataSource.driver.escape(name);
                    const [{ id }]: Array<{ id: unknown }> = await dataSource.query(
                        `SELECT ${q('id')} AS ${q('id')} FROM ${q('supplier')} WHERE ${q('code')} = 'global-goods'`,
                    );
                    const kept = project.fixture.manifest.channels.find(c => c.code === 'de')!;
                    await dataSource.query(
                        `DELETE FROM ${q('supplier_channels_channel')} WHERE ${q('supplierId')} = ${Number(id)} ` +
                            `AND ${q('channelId')} <> ${Number(kept.id)}`,
                    );
                });
            }, V3_FIXTURE_BUILD_TIMEOUT_MS);

            afterAll(async () => {
                await project?.close();
            });

            it(
                'run gives each row its Store and makes storeId NOT NULL, so verify finds the schema in sync',
                async () => {
                    const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                    expect(ran.exitCode, ran.envelope.error?.message ?? ran.stderr.slice(-2000)).toBe(0);
                    expect(ran.envelope.output.phase).toBe('migrated');
                    const { stores, nullable, joinTableLeft } = await readSuppliers(project);
                    const acme = project.fixture.manifest.channels.find(c => c.code === 'acme')!;
                    expect(String(stores['acme-supplies'])).toBe(String(acme.id));
                    expect(Object.values(stores).every(storeId => storeId != null)).toBe(true);
                    expect(nullable).toBe(false);
                    expect(joinTableLeft).toBe(false);
                    // Without the NOT NULL, verify finds supplier.storeId out of sync
                    expectVerified(project, 'migrated');
                },
                RUN_TIMEOUT_MS,
            );
        });

        describe('a row in several Channels', () => {
            let project: PluginStepsProject;

            beforeAll(async () => {
                project = await PluginStepsProject.create('store-record-conflict', {
                    entitiesPlugin: 'StoreRecord',
                });
                project.writeDecisions({ pluginSteps: { [PLUGIN]: { recordStores: { confirmed: true } } } });
            }, V3_FIXTURE_BUILD_TIMEOUT_MS);

            afterAll(async () => {
                await project?.close();
            });

            it(
                'run leaves storeId nullable, and keeps the v3 join table that says where the row was',
                async () => {
                    const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                    expect(ran.exitCode, ran.envelope.error?.message ?? ran.stderr.slice(-2000)).toBe(0);
                    const { stores, nullable, joinTableLeft } = await readSuppliers(project);
                    // global-goods is in three Channels, so migrateStoreRecordEntity() gives it no Store
                    expect(stores['global-goods']).toBeNull();
                    expect(stores['acme-supplies']).not.toBeNull();
                    expect(nullable).toBe(true);
                    expect(joinTableLeft).toBe(true);
                },
                RUN_TIMEOUT_MS,
            );
        });
    });
});
