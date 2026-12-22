/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    dropV3Fixture,
    fixtureDbOf,
    LoadedV3Fixture,
    loadV3Fixture,
    V3_FIXTURE_CUSTOM_FIELDS,
    V3_FIXTURE_VARIANTS,
    V3FixtureVariant,
} from '@tools/e2e/v3-fixtures';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { expect } from 'vitest';

import { packageDir, tablePath, tableSnapshot, TableSnapshot } from './upgrade-test-utils.js';

const CLI_DIR = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(CLI_DIR, '..');

/** The fixture database type of the run. */
export const DB = fixtureDbOf();
/** The Vendure 3 release of the specs that upgrade one release. */
export const MINOR = '3.8';
/**
 * A full upgrade of the fixture takes a few seconds on SQLite, and up to a minute on a server. To
 * drop a database can also take longer than the 10 seconds that Vitest gives a hook.
 */
export const RUN_TIMEOUT_MS = 5 * 60_000;

/** The parts of a full upgrade, in the order they run. See {@link partsOf}. */
export const UPGRADE_PARTS = [
    ...(DB === 'postgres' ? ['timestamptz'] : []),
    '1-prepare',
    '2-schema',
    '3-data',
    '4-deferred-schema',
    'order-pricing-backfill',
    'order-pricing-constraints',
];

/** The part of each upgrade migration, such as `2-schema`. */
export function partsOf(migrations: string[]): string[] {
    return migrations.map(name =>
        /^V4Upgrade(\w+?)\d+$/
            .exec(name)![1]
            .replace(/([a-z])([A-Z])/g, '$1-$2')
            .replace(/^(\d)/, '$1-')
            .toLowerCase(),
    );
}

export interface CliRun {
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

/** A new temporary folder for a project. */
export function createProjectDir(name: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), `vendure-${name}-`));
}

/**
 * Loads a copy of the fixture for a project. The specs run in parallel and share the database
 * server, so `name`, which names the database, must be unique among them.
 */
export function loadProjectFixture(
    dir: string,
    name: string,
    minor = MINOR,
    variant?: V3FixtureVariant,
): Promise<LoadedV3Fixture> {
    return loadV3Fixture(minor, DB, {
        name: name.replace(/[-.]/g, '_'),
        sqliteDir: dir,
        sqliteDriver: 'better-sqlite3',
        variant,
    });
}

interface ProjectFiles {
    /** The plugin class that the config imports and has in its plugins. */
    plugin?: { name: string; from: string };
    /** The dependencies next to `@vendure/core`. */
    dependencies?: Record<string, string>;
    /**
     * Whether TypeScript follows the imports of the config, as in a project of a user. The CLI
     * then parses the types of `@vendure/core` and its dependencies each time it starts, which
     * is more than half of the CPU time of a short command. Only the rolling deployment does it.
     */
    resolveImports?: boolean;
}

/**
 * A v4 project around a copy of the fixture: its config reads the connection from the environment
 * and declares the fixture's custom fields, its migrations folder has the v3 migration that the
 * fixture recorded, and its decisions file answers the decisions the preview asks for. Its
 * `@vendure/core` is the repository's.
 */
export class UpgradeProject {
    constructor(
        readonly dir: string,
        readonly fixture: LoadedV3Fixture,
        files: ProjectFiles = {},
    ) {
        this.writeFiles(files);
    }

    private writeFiles({ plugin, dependencies, resolveImports = false }: ProjectFiles) {
        const modules = path.join(this.dir, 'node_modules');
        fs.mkdirSync(path.join(modules, '@vendure'), { recursive: true });
        fs.symlinkSync(path.join(PACKAGES_DIR, 'core'), path.join(modules, '@vendure/core'), 'dir');
        fs.symlinkSync(path.join(PACKAGES_DIR, 'common'), path.join(modules, '@vendure/common'), 'dir');
        fs.symlinkSync(packageDir('typeorm'), path.join(modules, 'typeorm'), 'dir');
        this.write('package.json', {
            name: 'v4-shop',
            private: true,
            dependencies: { '@vendure/core': '4.0.0', ...dependencies },
        });
        this.write('tsconfig.json', {
            compilerOptions: {
                module: 'commonjs',
                target: 'es2022',
                strict: true,
                esModuleInterop: true,
                skipLibCheck: true,
                experimentalDecorators: true,
                noResolve: !resolveImports,
            },
        });
        fs.mkdirSync(path.join(this.dir, 'src'));
        fs.writeFileSync(
            path.join(this.dir, 'src/vendure-config.ts'),
            `import { NoopLogger, UuidIdStrategy, VendureConfig } from '@vendure/core';
import path from 'node:path';
${plugin ? `import { ${plugin.name} } from '${plugin.from}';\n` : ''}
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
    plugins: [${plugin?.name ?? ''}],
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
        this.writeDecisions();
    }

    writeDecisions(extra: object = {}) {
        this.write('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            sellerChannels: { 'bobs-parts': 'seller', 'alices-wares': 'seller-and-store' },
            customerPools: 'shared',
            ...extra,
        });
    }

    protected write(file: string, content: object) {
        fs.writeFileSync(path.join(this.dir, file), `${JSON.stringify(content, null, 2)}\n`);
    }

    /**
     * Drops the join table of the fixture's Supplier plugin, for a project without that plugin:
     * without its entity, the table has no v4 shape, which the preflight refuses.
     */
    async dropSupplierJoinTable(fixture = this.fixture) {
        await this.query(async dataSource => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                const { schema, entityPrefix } = fixture.manifest.connection ?? {};
                await queryRunner.dropTable(
                    [schema, `${entityPrefix ?? ''}supplier_channels_channel`].filter(Boolean).join('.'),
                );
            } finally {
                await queryRunner.release();
            }
        }, fixture);
    }

    /** Runs the built CLI in the project, and returns the envelope of its JSON output. */
    cli(args: string[], env: Record<string, string> = {}, cwd: string = this.dir): CliRun {
        const { variant } = this.fixture.manifest;
        const child = spawnSync(process.execPath, [path.join(CLI_DIR, 'dist/cli.js'), ...args, '--json'], {
            cwd,
            encoding: 'utf-8',
            env: {
                ...process.env,
                UPGRADE_E2E_CONFIG: JSON.stringify({
                    dbConnectionOptions: this.fixture.dbConnectionOptions,
                    customFields: V3_FIXTURE_CUSTOM_FIELDS,
                    // The v4 config keeps the id strategy of the v3 server
                    entityIdStrategy: variant ? V3_FIXTURE_VARIANTS[variant].entityIdStrategy : undefined,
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

    /** Checks the upgraded database as `vendure migrate upgrade verify` does. */
    expectVerified(phase: 'migrated' | 'finish-pending') {
        const verified = this.cli(['migrate', 'upgrade', 'verify']);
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

    files(): string[] {
        return fs.readdirSync(path.join(this.dir, 'migrations')).sort();
    }

    async query<T>(work: (dataSource: DataSource) => Promise<T>, fixture = this.fixture): Promise<T> {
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

    /** The tables of the database. See {@link tableSnapshot}. */
    snapshot(): Promise<TableSnapshot> {
        return this.query(dataSource => tableSnapshot(dataSource, DB));
    }

    /** The names of the migrations that the database has recorded, in the order they ran. */
    async executedMigrations(fixture = this.fixture): Promise<string[]> {
        return this.query(async dataSource => {
            const [name, id] = ['name', 'id'].map(column => dataSource.driver.escape(column));
            const table = tablePath(dataSource, 'migrations', { prefixed: false });
            const rows: Array<{ name: string }> = await dataSource.query(
                `SELECT ${name} AS ${name} FROM ${table} ORDER BY ${id}`,
            );
            return rows.map(row => row.name);
        }, fixture);
    }

    async close() {
        try {
            await dropV3Fixture(this.fixture);
        } finally {
            fs.rmSync(this.dir, { recursive: true, force: true });
        }
    }
}

/** A project without plugins, for the specs of `generate` and `run`. */
export async function createUpgradeProject(
    name: string,
    {
        minor,
        variant,
        resolveImports,
    }: { minor?: string; variant?: V3FixtureVariant } & Pick<ProjectFiles, 'resolveImports'> = {},
): Promise<UpgradeProject> {
    const dir = createProjectDir(`upgrade-${name}`);
    const fixture = await loadProjectFixture(dir, `upgrade_run_${name}`, minor, variant);
    const project = new UpgradeProject(dir, fixture, { resolveImports });
    await project.dropSupplierJoinTable();
    return project;
}
