/* eslint-disable @typescript-eslint/no-non-null-assertion */
import type { CommandContext } from '@vendure/common/lib/command';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as typeorm from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';

import { upgradeGenerateDefinition } from './generate/upgrade-generate.command.js';
import type { UpgradeGenerateOutput } from './generate/upgrade-generate.schema.js';
import type { Finding } from './preflight.js';
import { PREFLIGHT_CODES, runPreflight } from './preflight.js';
import { upgradeRunDefinition } from './run/upgrade-run.command.js';
import { resumeHint, resumeSchemaMigration } from './run/upgrade-run.run.js';
import type { UpgradeRunOutput } from './run/upgrade-run.schema.js';
import { upgradeStatusDefinition } from './status/upgrade-status.command.js';
import {
    findUpgradeFiles,
    isUpgradeMigrationClass,
    markedStatements,
    UNMATCHED_ID_COLUMN_MARKER,
    upStatements,
} from './upgrade-files.js';

const project = vi.hoisted(() => {
    const config: { dbConnectionOptions: Record<string, unknown> } = { dbConnectionOptions: {} };
    // The functions of the project's v4 core that the phases call
    const core: Record<string, unknown> = {};
    // The findings of the preflight and the previews that generate checks
    const previewFindings: Finding[] = [];
    // How often a command loaded the project
    const loads = { count: 0 };
    return { config, core, previewFindings, loads };
});

vi.mock('../migration-project.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../migration-project.js')>()),
    openMigrationProject: () => {
        project.loads.count++;
        return Promise.resolve({ config: project.config, resolvedBy: 'test', projectDir: '/' });
    },
}));

vi.mock('../../../shared/project-core.js', () => ({
    requireFromProjectCore: () => typeorm,
    requireFromProject: (name: string) => {
        if (name === '@vendure/core/package.json') {
            return { version: '4.0.0' };
        }
        throw new Error(`Cannot find module '${name}'`);
    },
    // Each module of the project's core has only its own functions
    requireProjectCore: () => ({
        runMigrations: project.core.runMigrations,
        generateMigration: project.core.generateMigration,
    }),
    requireProjectCoreUpgrade: () =>
        Object.fromEntries(
            Object.entries(project.core).filter(
                ([name]) => !['runMigrations', 'generateMigration'].includes(name),
            ),
        ),
    withCoreRunningInCli: (fn: () => Promise<unknown>) => fn(),
}));

vi.mock('./preview/upgrade-preview.run.js', () => ({
    readPreviews: () => Promise.resolve({ findings: project.previewFindings }),
}));

let dir: string;
let dbFile: string;
let migrationsDir: string;

const PARTS = ['1-prepare', '2-schema', '3-data', '4-deferred-schema', 'order-pricing-backfill'];
const className = (part: string, timestamp: number) =>
    `V4Upgrade${part
        .split('-')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join('')}${timestamp}`;

/** A v3 database: Channels, and Orders without the v4 pricing columns. */
function createV3Database() {
    const db = new Database(dbFile);
    db.exec(`
        CREATE TABLE "channel" ("id" integer PRIMARY KEY);
        CREATE TABLE "product" ("id" integer PRIMARY KEY, "createdAt" datetime NOT NULL);
        CREATE TABLE "order" ("id" integer PRIMARY KEY, "subTotal" integer NOT NULL);
    `);
    db.close();
}

/** What the upgrade migrations leave: v4 tables, and the v3 ones only with `rolling`. */
function upgradeDatabase({ rolling }: { rolling: boolean }) {
    const db = new Database(dbFile);
    db.exec(`
        CREATE TABLE IF NOT EXISTS "store" ("id" integer PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS "v4_seller_channel" ("id" integer PRIMARY KEY);
        DROP TABLE "order";
        CREATE TABLE "order" ("id" integer PRIMARY KEY, "pricingStatus" varchar NOT NULL, "total" integer NOT NULL);
        ${rolling ? '' : 'DROP TABLE "channel"; DROP TABLE "v4_seller_channel";'}
    `);
    db.close();
}

function recordMigration(name: string) {
    const db = new Database(dbFile);
    db.exec(
        'CREATE TABLE IF NOT EXISTS "migrations" ("id" integer PRIMARY KEY AUTOINCREMENT, "timestamp" bigint NOT NULL, "name" varchar NOT NULL)',
    );
    db.prepare('INSERT INTO "migrations" ("timestamp", "name") VALUES (?, ?)').run(
        Number(/\d+$/.exec(name)![0]),
        name,
    );
    db.close();
}

function executedMigrations(): string[] {
    const db = new Database(dbFile);
    try {
        return (
            db.prepare('SELECT "name" FROM "migrations" ORDER BY "id"').all() as Array<{ name: string }>
        ).map(row => row.name);
    } catch {
        return [];
    } finally {
        db.close();
    }
}

/** The generator: one file per part, with one statement each, as `generateMigration()` writes them. */
function generateMigration(
    _config: unknown,
    options: {
        outputDir: string;
        v4Upgrade?: { rolling?: boolean };
        v4UpgradeSteps?: Array<{ phase: string }>;
    },
) {
    fs.mkdirSync(options.outputDir, { recursive: true });
    // As core does: the before-schema steps of the plugins are written alone, until they have run
    if (
        options.v4UpgradeSteps?.some(step => step.phase === 'before-schema') &&
        !executedMigrations().some(name => name.startsWith('V4Upgrade0Prepare'))
    ) {
        const file = path.join(options.outputDir, '1700000000000-v4-upgrade-0-prepare.ts');
        fs.writeFileSync(
            file,
            `export class ${className('0-prepare', 1700000000000)} {\n   public async up(queryRunner) {\n` +
                '        await queryRunner.query(`-- 0-prepare`);\n   }\n\n   public async down(queryRunner) {\n   }\n}\n',
        );
        return Promise.resolve(file);
    }
    PARTS.filter(part => !(options.v4Upgrade?.rolling && part === '4-deferred-schema')).forEach((part, i) => {
        const timestamp = 1700000000001 + i;
        fs.writeFileSync(
            path.join(options.outputDir, `${timestamp}-v4-upgrade-${part}.ts`),
            `export class ${className(part, timestamp)} {\n   public async up(queryRunner) {\n` +
                `        await queryRunner.query(\`-- ${part}\`);\n   }\n\n   public async down(queryRunner) {\n   }\n}\n`,
        );
    });
    return Promise.resolve(path.join(options.outputDir, '1700000000002-v4-upgrade-2-schema.ts'));
}

/**
 * `runMigrations()`: runs the upgrade migrations of the folder that have not run, in order, and
 * records each. `failIn` makes the migration of that part fail, as a failed statement would, or with
 * the error `failWith`.
 */
function runMigrations(state: { failIn?: string; failWith?: Error; rolling?: boolean } = {}) {
    return vi.fn(
        (
            _config: unknown,
            options?: { onMigration?: (event: { migration: string; state: string }) => void },
        ) => {
            const executed = executedMigrations();
            const ran: string[] = [];
            for (const file of findUpgradeFiles(migrationsDir, executed).filter(f => !f.applied)) {
                const name = className(file.part, file.timestamp);
                options?.onMigration?.({ migration: name, state: 'started' });
                if (file.part === state.failIn) {
                    return Promise.reject(
                        state.failWith ?? new Error('Deadlock found when trying to get lock'),
                    );
                }
                recordMigration(name);
                options?.onMigration?.({ migration: name, state: 'done' });
                ran.push(name);
            }
            // The 0-prepare migration of the plugins does not change the schema of the upgrade
            if (ran.some(name => !name.startsWith('V4Upgrade0Prepare'))) {
                upgradeDatabase({ rolling: !!state.rolling });
            }
            return Promise.resolve(ran);
        },
    );
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-run-'));
    dbFile = path.join(dir, 'shop.sqlite');
    migrationsDir = path.join(dir, 'migrations');
    project.config.dbConnectionOptions = { type: 'better-sqlite3', database: dbFile, synchronize: false };
    project.previewFindings.length = 0;
    project.core.verifyV4UpgradeOfDatabase = vi.fn();
    project.core.generateV4UpgradeFinishMigration = vi.fn();
    project.core.generateV4UpgradeSchemaMigration = vi.fn();
    project.core.generateMigration = vi.fn(generateMigration);
    project.core.runMigrations = runMigrations();
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

const baseInput = () => ({ dbUrl: `sqlite:${dbFile}`, out: migrationsDir });

const generate = (input: Record<string, unknown> = {}) =>
    runCommandInHarness(upgradeGenerateDefinition, { ...baseInput(), ...input });

/** Runs run with the consents its plan asks for, as a caller that agreed would. */
async function runUpgrade(input: Record<string, unknown> = {}) {
    const withDir = { ...baseInput(), ...input };
    const first = await runCommandInHarness(upgradeRunDefinition, withDir);
    const consents = (first.envelope.needs ?? []).flatMap(need =>
        need.kind === 'consent' ? [[need.consent, need.digest] as const] : [],
    );
    if (!consents.length) {
        return first;
    }
    return runCommandInHarness(upgradeRunDefinition, { ...withDir, ...Object.fromEntries(consents) });
}

const fileNames = (files: string[]) => files.map(file => path.basename(file));

const SCHEMA_FILE = '1700000000002-v4-upgrade-2-schema.ts';
const RECREATED = 'await queryRunner.query(`ALTER TABLE "item" DROP COLUMN "variantId"`, []);';

/**
 * Adds to the schema migration a drop of an id column that the generator could not leave out,
 * with the comment the generator writes above it.
 */
function markSchemaStatement() {
    const file = path.join(migrationsDir, SCHEMA_FILE);
    fs.writeFileSync(
        file,
        fs
            .readFileSync(file, 'utf-8')
            .replace(
                '        await queryRunner.query(`-- 2-schema`);',
                '        // VENDURE_UPGRADE_CHECK: the next statement drops an id column, and the one after it\n' +
                    `        ${RECREATED}\n` +
                    '        await queryRunner.query(`-- 2-schema`);',
            ),
    );
}

describe('vendure migrate upgrade generate', () => {
    it('writes the upgrade migrations of a v3 database, and nothing more when run again', async () => {
        createV3Database();

        const first = await generate();

        expect(first.exitCode).toBe(0);
        const output = first.envelope.output as UpgradeGenerateOutput;
        expect(output).toMatchObject({
            phase: 'v3',
            written: true,
            rolling: false,
            outputDir: migrationsDir,
        });
        expect(fileNames(output.files)).toEqual([
            '1700000000001-v4-upgrade-1-prepare.ts',
            '1700000000002-v4-upgrade-2-schema.ts',
            '1700000000003-v4-upgrade-3-data.ts',
            '1700000000004-v4-upgrade-4-deferred-schema.ts',
            '1700000000005-v4-upgrade-order-pricing-backfill.ts',
        ]);
        expect(output.next?.path).toEqual(['migrate', 'upgrade', 'run']);
        expect(project.core.generateMigration).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ name: 'v4-upgrade', outputDir: migrationsDir }),
        );

        const second = await generate();

        expect(second.exitCode).toBe(0);
        expect(second.envelope.output).toMatchObject({ written: false, files: output.files });
        expect(project.core.generateMigration).toHaveBeenCalledTimes(1);
    });

    it('passes --rolling to the generator over the decisions file', async () => {
        createV3Database();
        fs.writeFileSync(path.join(dir, 'decisions.json'), JSON.stringify({ rolling: false }));

        const { envelope } = await generate({ rolling: true, decisions: path.join(dir, 'decisions.json') });

        expect(envelope.output).toMatchObject({ rolling: true });
        expect(fileNames((envelope.output as UpgradeGenerateOutput).files)).not.toContain(
            '1700000000004-v4-upgrade-4-deferred-schema.ts',
        );
        expect(project.core.generateMigration).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ v4Upgrade: expect.objectContaining({ rolling: true }) }),
        );
    });

    it('refuses --rolling when the files that have not run were written without it', async () => {
        createV3Database();
        await generate();

        const { envelope, exitCode } = await generate({ rolling: true });

        expect(exitCode).toBe(1);
        expect(envelope.error).toMatchObject({ code: 'migrate.upgrade-rolling-mismatch' });
        expect(project.core.generateMigration).toHaveBeenCalledTimes(1);
    });

    it('writes nothing on a blocker of the preview', async () => {
        createV3Database();
        project.previewFindings.push({
            code: PREFLIGHT_CODES.synchronizeOn,
            severity: 'blocker',
            message: 'synchronize is on',
        });

        const { envelope, exitCode } = await generate();

        expect(exitCode).toBe(1);
        expect(envelope.status).toBe('failed');
        expect(envelope.output).toMatchObject({ written: false, files: [] });
        expect(project.core.generateMigration).not.toHaveBeenCalled();
    });

    it('writes nothing while a decision is open, and asks a person for it', async () => {
        createV3Database();
        project.previewFindings.push({
            code: 'customer-pools',
            severity: 'decision',
            message: 'Customers of the tenants share an email address.',
            fix: { description: 'Set "customerPools" in vendure-v4-upgrade.json' },
        });

        const { envelope } = await generate();

        expect(envelope.status).toBe('incomplete');
        expect(envelope.needs).toEqual([
            expect.objectContaining({ kind: 'person', action: 'decide', code: 'customer-pools' }),
        ]);
        expect(project.core.generateMigration).not.toHaveBeenCalled();
    });

    it('does nothing on an upgraded database', async () => {
        createV3Database();
        upgradeDatabase({ rolling: false });

        const { envelope, exitCode } = await generate();

        expect(exitCode).toBe(0);
        expect(envelope.output).toMatchObject({ phase: 'migrated', nothingToDo: true, files: [] });
        expect(project.core.generateMigration).not.toHaveBeenCalled();
    });

    it('refuses a database on which the upgrade has started, when its migrations are not in the folder', async () => {
        createV3Database();
        upgradeDatabase({ rolling: true });
        // The order pricing backfill has not run
        const db = new Database(dbFile);
        db.exec(`DROP TABLE "order"; CREATE TABLE "order" ("id" integer PRIMARY KEY, "pricingStatus" varchar, "total" integer);
                 INSERT INTO "order" ("id") VALUES (1);`);
        db.close();

        const { envelope } = await generate();

        expect(envelope.error?.code).toBe('migrate.upgrade-files-missing');
        expect(project.core.generateMigration).not.toHaveBeenCalled();
    });
});

describe('the date columns that the timestamptz migration leaves', () => {
    it('generate reports them, as the generator of @vendure/core lists them', async () => {
        const core = await import('@vendure/core/dist/migrate.js');
        createV3Database();
        await generate();
        const name = 'v4-upgrade-timestamptz';
        const write = (left: string[]) =>
            fs.writeFileSync(
                path.join(migrationsDir, `1700000000000-${name}.ts`),
                core.getTimestamptzMigrationTemplate(name, 1700000000000, 138, left),
            );
        const findings = async () =>
            ((await generate()).envelope.output as UpgradeGenerateOutput).findings.filter(
                f => f.code === 'timestamp-columns-left',
            );

        write([]);
        expect(await findings()).toEqual([]);

        write(['review.createdAt', 'review.updatedAt']);
        expect(await findings()).toEqual([
            expect.objectContaining({
                severity: 'warning',
                message: expect.stringContaining('review.createdAt, review.updatedAt'),
            }),
        ]);
    });
});

describe('a statement that drops and re-adds an id column', () => {
    it('is found in a migration that the generator of @vendure/core marked', async () => {
        const core = await import('@vendure/core/dist/migrate.js');
        const drop = '        await queryRunner.query(`ALTER TABLE "item" DROP COLUMN "id"`, []);';
        const add = '        await queryRunner.query(`ALTER TABLE "item" ADD "id" uuid NOT NULL`, []);';
        const file = path.join(dir, SCHEMA_FILE);
        fs.writeFileSync(
            file,
            core.getTemplate(
                'v4-upgrade-2-schema',
                1700000000002,
                core.withUnmatchedIdColumnMarkers([drop, add], [drop]),
                [],
            ),
        );

        expect(UNMATCHED_ID_COLUMN_MARKER).toBe(core.UNMATCHED_ID_COLUMN_MARKER);
        expect(markedStatements(file)).toEqual([{ file, statement: drop.trim() }]);
    });

    it('generate reports it as a finding', async () => {
        createV3Database();
        await generate();
        markSchemaStatement();

        const { envelope } = await generate();

        expect((envelope.output as UpgradeGenerateOutput).findings).toEqual([
            expect.objectContaining({
                code: 'id-column-recreated',
                severity: 'warning',
                message: expect.stringContaining(RECREATED),
            }),
        ]);
    });

    it('run refuses to run the migrations, and names the statement', async () => {
        createV3Database();
        await generate();
        markSchemaStatement();

        const { envelope, exitCode } = await runUpgrade();

        expect(exitCode).toBe(1);
        expect(envelope.error).toMatchObject({ code: 'migrate.upgrade-run-id-column-recreated' });
        expect(envelope.error?.message).toContain(RECREATED);
        expect(envelope.error?.message).toContain(SCHEMA_FILE);
        expect(project.core.runMigrations).not.toHaveBeenCalled();
    });

    it('run runs the migrations once the comment is deleted', async () => {
        createV3Database();
        await generate();
        markSchemaStatement();
        const file = path.join(migrationsDir, SCHEMA_FILE);
        fs.writeFileSync(
            file,
            fs
                .readFileSync(file, 'utf-8')
                .split('\n')
                .filter(line => !line.includes('VENDURE_UPGRADE_CHECK'))
                .join('\n'),
        );

        const { exitCode } = await runUpgrade();

        expect(exitCode).toBe(0);
        expect(project.core.runMigrations).toHaveBeenCalled();
    });
});

describe('vendure migrate upgrade run', () => {
    it('asks for the backup and run consents, then writes and runs the upgrade migrations', async () => {
        createV3Database();

        const first = await runCommandInHarness(upgradeRunDefinition, baseInput());

        expect(first.envelope.status).toBe('incomplete');
        expect(first.envelope.needs?.map(n => (n.kind === 'consent' ? n.consent : n.kind))).toEqual([
            'backup',
            'runUpgrade',
        ]);
        expect(first.envelope.needs?.[0]).toMatchObject({
            preview: { backupOf: { type: 'better-sqlite3', database: dbFile }, generateInto: migrationsDir },
        });
        expect(project.core.generateMigration).not.toHaveBeenCalled();

        const { envelope, exitCode, events } = await runUpgrade();

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeRunOutput;
        expect(fileNames(output.generated)).toHaveLength(5);
        expect(output.migrationsRan).toEqual(PARTS.map((part, i) => className(part, 1700000000001 + i)));
        expect(output.phase).toBe('migrated');
        expect(output.next.map(fix => fix.path)).toEqual([['migrate', 'upgrade', 'verify']]);
        expect(
            events.filter(e => e.type === 'progress').map(e => (e as unknown as { message: string }).message),
        ).toEqual(
            expect.arrayContaining([
                'Running V4Upgrade1Prepare1700000000001',
                'Ran V4Upgrade1Prepare1700000000001',
                'Ran V4UpgradeOrderPricingBackfill1700000000005',
            ]),
        );
    });

    // Loading the project type-checks its source, which takes gigabytes on a large one
    it('loads the project once, also to read the database after the migrations', async () => {
        createV3Database();
        const { envelope } = await runCommandInHarness(upgradeRunDefinition, baseInput());
        const consents = (envelope.needs ?? []).flatMap(need =>
            need.kind === 'consent' ? [[need.consent, need.digest] as const] : [],
        );
        project.loads.count = 0;

        const { exitCode } = await runCommandInHarness(upgradeRunDefinition, {
            ...baseInput(),
            ...Object.fromEntries(consents),
        });

        expect(exitCode).toBe(0);
        expect(project.loads.count).toBe(1);
    });

    it('does nothing, and asks no consent, once the upgrade has run', async () => {
        createV3Database();
        await runUpgrade();
        vi.mocked(project.core.runMigrations as () => void).mockClear();

        const { envelope, exitCode } = await runCommandInHarness(upgradeRunDefinition, baseInput());

        expect(exitCode).toBe(0);
        expect(envelope.output).toMatchObject({ nothingToDo: true, migrationsRan: [] });
        expect(project.core.runMigrations).not.toHaveBeenCalled();
    });

    // OSS-2097 — only "Cannot convert undefined or null to object" was printed
    it('prints where a bug of the code is, and that it is one', async () => {
        createV3Database();
        let bug: Error | undefined;
        try {
            Object.keys(undefined as any);
        } catch (e) {
            bug = e as Error;
        }
        // Core names the step that failed, and has the error itself as the cause.
        const failWith = Object.assign(new Error(`The step "moveRows" failed. ${bug?.message ?? ''}`), {
            cause: bug,
        });
        project.core.runMigrations = runMigrations({ failIn: '3-data', failWith });

        const { envelope } = await runUpgrade();

        expect(envelope.error?.message).toContain('The step "moveRows" failed. Cannot convert undefined');
        expect(envelope.error?.message).toMatch(/at .*upgrade-generate-run\.spec\.ts:\d+/);
        expect(envelope.error?.message).toContain('probably a bug');
    });

    it('names the failed migration, and continues with it when run again', async () => {
        createV3Database();
        project.core.runMigrations = runMigrations({ failIn: '3-data' });

        const failed = await runUpgrade();

        expect(failed.exitCode).toBe(1);
        expect(failed.envelope.error?.code).toBe('migrate.upgrade-run-failed');
        expect(failed.envelope.error?.message).toContain('V4Upgrade3Data1700000000003');
        expect(failed.envelope.error?.message).toContain('skips the data it migrated');
        expect(failed.envelope.error?.message).not.toContain('probably a bug');
        expect(executedMigrations()).toEqual([
            'V4Upgrade1Prepare1700000000001',
            'V4Upgrade2Schema1700000000002',
        ]);

        project.core.runMigrations = runMigrations();
        const resumed = await runUpgrade();

        expect(resumed.exitCode).toBe(0);
        const output = resumed.envelope.output as UpgradeRunOutput;
        expect(output.generated).toEqual([]);
        expect(output.migrationsRan).toEqual([
            'V4Upgrade3Data1700000000003',
            'V4Upgrade4DeferredSchema1700000000004',
            'V4UpgradeOrderPricingBackfill1700000000005',
        ]);
        expect(project.core.generateMigration).toHaveBeenCalledTimes(1);
    });

    it('points at finish after a rolling deployment', async () => {
        createV3Database();
        project.core.runMigrations = runMigrations({ rolling: true });

        const { envelope } = await runUpgrade({ rolling: true });

        const output = envelope.output as UpgradeRunOutput;
        expect(output.phase).toBe('finish-pending');
        expect(output.next.map(fix => fix.path)).toEqual([
            ['migrate', 'upgrade', 'verify'],
            ['migrate', 'upgrade', 'finish'],
        ]);
    });

    it('says so when the migrations patterns do not load the upgrade migrations', async () => {
        createV3Database();
        project.core.runMigrations = vi.fn(() => Promise.resolve([]));

        const { envelope } = await runUpgrade();

        expect(envelope.error?.code).toBe('migrate.upgrade-run-not-loaded');
        expect(envelope.error?.message).toContain('1700000000001-v4-upgrade-1-prepare.ts');
    });
});

describe('the upgrade steps of the plugins that come before the schema', () => {
    /** A project whose plugin package declares a step of each phase. */
    function installPlugin() {
        fs.writeFileSync(
            path.join(dir, 'package.json'),
            JSON.stringify({
                name: 'shop',
                dependencies: { '@vendure/core': '4.0.0', '@acme/quotes': '1.0.0' },
            }),
        );
        const pluginDir = path.join(dir, 'node_modules/@acme/quotes');
        fs.mkdirSync(pluginDir, { recursive: true });
        fs.writeFileSync(
            path.join(pluginDir, 'package.json'),
            JSON.stringify({
                name: '@acme/quotes',
                vendure: {
                    upgrade: {
                        steps: [
                            { phase: 'before-schema', import: '@acme/quotes', export: 'snapshotQuotes' },
                            { phase: 'after-channels', import: '@acme/quotes', export: 'moveQuotes' },
                        ],
                    },
                },
            }),
        );
    }

    beforeEach(() => {
        installPlugin();
        vi.spyOn(process, 'cwd').mockReturnValue(dir);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('generate writes the 0-prepare migration alone, and the others once it has run', async () => {
        createV3Database();

        const first = await generate();

        expect(first.exitCode).toBe(0);
        const output = first.envelope.output as UpgradeGenerateOutput;
        expect(fileNames(output.files)).toEqual(['1700000000000-v4-upgrade-0-prepare.ts']);
        expect(output.next?.path).toEqual(['migrate', 'upgrade', 'run']);
        expect(output.next?.description).toContain('0-prepare');
        expect(project.core.generateMigration).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                v4UpgradeSteps: [
                    expect.objectContaining({ package: '@acme/quotes', export: 'snapshotQuotes' }),
                    expect.objectContaining({ package: '@acme/quotes', export: 'moveQuotes' }),
                ],
            }),
        );
        const status = await runCommandInHarness(upgradeStatusDefinition, baseInput());
        expect(status.envelope.output).toMatchObject({
            phase: 'v3',
            steps: expect.arrayContaining([{ step: 'plugin-steps-before-schema', state: 'pending' }]),
            upgradeSteps: [
                expect.objectContaining({ phase: 'before-schema', export: 'snapshotQuotes' }),
                expect.objectContaining({ phase: 'after-channels', export: 'moveQuotes' }),
            ],
        });

        recordMigration(className('0-prepare', 1700000000000));
        const prepared = await runCommandInHarness(upgradeStatusDefinition, baseInput());
        expect(prepared.envelope.output).toMatchObject({
            phase: 'prepared',
            next: { path: ['migrate', 'upgrade', 'generate'] },
        });

        const second = await generate();

        expect(second.envelope.output).toMatchObject({ phase: 'prepared', written: true });
        expect(fileNames((second.envelope.output as UpgradeGenerateOutput).files)).toEqual([
            '1700000000001-v4-upgrade-1-prepare.ts',
            '1700000000002-v4-upgrade-2-schema.ts',
            '1700000000003-v4-upgrade-3-data.ts',
            '1700000000004-v4-upgrade-4-deferred-schema.ts',
            '1700000000005-v4-upgrade-order-pricing-backfill.ts',
        ]);
    });

    it('run runs the 0-prepare migration, then generates and runs the others', async () => {
        createV3Database();

        const { envelope, exitCode } = await runUpgrade();

        expect(exitCode, JSON.stringify(envelope.error)).toBe(0);
        const output = envelope.output as UpgradeRunOutput;
        expect(output.migrationsRan).toEqual([
            className('0-prepare', 1700000000000),
            ...PARTS.map((part, i) => className(part, 1700000000001 + i)),
        ]);
        expect(fileNames(output.generated)).toHaveLength(6);
        expect(output.phase).toBe('migrated');
        expect(project.core.generateMigration).toHaveBeenCalledTimes(2);
    });

    it('run continues after a failure in the 0-prepare migration', async () => {
        createV3Database();
        project.core.runMigrations = runMigrations({ failIn: '0-prepare' });

        const failed = await runUpgrade();

        expect(failed.envelope.error).toMatchObject({ code: 'migrate.upgrade-run-failed' });
        expect(failed.envelope.error?.message).toContain('The upgrade steps of the plugins skip the work');
        expect(executedMigrations()).toEqual([]);

        project.core.runMigrations = runMigrations();
        const resumed = await runUpgrade();

        expect(resumed.exitCode, JSON.stringify(resumed.envelope)).toBe(0);
        const output = resumed.envelope.output as UpgradeRunOutput;
        expect(output.migrationsRan[0]).toBe(className('0-prepare', 1700000000000));
        expect(output.phase).toBe('migrated');
    });
});

describe('resumeSchemaMigration()', () => {
    const schemaFile = () => path.join(migrationsDir, '1700000000002-v4-upgrade-2-schema.ts');
    const statement = (sql: string) => `await queryRunner.query(\`${sql}\`);`;

    function writeSchemaFile(statements: string[]) {
        fs.mkdirSync(migrationsDir, { recursive: true });
        fs.writeFileSync(
            schemaFile(),
            `export class V4Upgrade2Schema1700000000002 {\n   public async up(queryRunner) {\n` +
                statements.map(s => `        ${statement(s)}`).join('\n') +
                `\n   }\n\n   public async down(queryRunner) {\n   }\n}\n`,
        );
    }

    const mysqlTarget = (type = 'mysql') =>
        ({
            database: { type, database: 'shop' },
            decisions: { decisions: {} },
            project: {
                config: project.config,
                connectionOptions: project.config.dbConnectionOptions,
            },
        }) as unknown as Parameters<typeof resumeSchemaMigration>[1];

    const ctx = (consent: CommandContext['consent']) =>
        ({ progress: vi.fn(), consent }) as unknown as CommandContext;

    const file = () => findUpgradeFiles(migrationsDir, [])[0];

    beforeEach(() => {
        writeSchemaFile(['CREATE TABLE `store`', 'ALTER TABLE `customer` ADD `poolId` int NULL']);
    });

    it('writes the migration again with the statements that have not run, after consent', async () => {
        project.core.generateV4UpgradeSchemaMigration = vi.fn(() =>
            Promise.resolve({
                content: 'export class V4Upgrade2Schema1700000000002 {}',
                statements: [`        ${statement('ALTER TABLE `customer` ADD `poolId` int NULL')}`],
            }),
        );
        const consent = vi.fn(() => Promise.resolve(true as const));

        const result = await resumeSchemaMigration(
            project.core as never,
            mysqlTarget(),
            {},
            file(),
            ctx(consent),
        );

        expect(consent).toHaveBeenCalledWith(
            'regenerateSchema',
            expect.objectContaining({ file: schemaFile() }),
        );
        expect(result).toEqual({ file: schemaFile(), original: `${schemaFile()}.orig`, statements: 1 });
        expect(fs.readFileSync(schemaFile(), 'utf-8')).toBe('export class V4Upgrade2Schema1700000000002 {}');
        expect(fs.readFileSync(`${schemaFile()}.orig`, 'utf-8')).toContain('CREATE TABLE `store`');
        // The kept file is not a migration
        expect(findUpgradeFiles(migrationsDir, []).map(f => f.file)).toEqual([schemaFile()]);
    });

    it('keeps the file of the first run when it writes the migration again a second time', async () => {
        fs.writeFileSync(`${schemaFile()}.orig`, 'first');
        project.core.generateV4UpgradeSchemaMigration = vi.fn(() =>
            Promise.resolve({ content: 'second', statements: [] }),
        );

        await resumeSchemaMigration(
            project.core as never,
            mysqlTarget(),
            {},
            file(),
            ctx(() => Promise.resolve(true as const)),
        );

        expect(fs.readFileSync(`${schemaFile()}.orig`, 'utf-8')).toBe('first');
        expect(fs.readFileSync(schemaFile(), 'utf-8')).toBe('second');
        expect(fs.readdirSync(migrationsDir).sort()).toEqual([
            '1700000000002-v4-upgrade-2-schema.ts',
            '1700000000002-v4-upgrade-2-schema.ts.orig',
        ]);
    });

    it('returns the consent need, and changes nothing, without the consent', async () => {
        project.core.generateV4UpgradeSchemaMigration = vi.fn(() =>
            Promise.resolve({ content: 'new', statements: [] }),
        );
        const need = {
            kind: 'consent',
            consent: 'regenerateSchema',
            description: '',
            digest: 'abc',
        } as const;

        const result = await resumeSchemaMigration(
            project.core as never,
            mysqlTarget(),
            {},
            file(),
            ctx(() => Promise.resolve(need)),
        );

        expect(result).toMatchObject({ vendureResult: 'incomplete', needs: [need] });
        expect(fs.existsSync(`${schemaFile()}.orig`)).toBe(false);
    });

    it('keeps the migration when none of its statements has run', async () => {
        project.core.generateV4UpgradeSchemaMigration = vi.fn(() =>
            Promise.resolve({
                content: 'new',
                statements: [
                    statement('CREATE TABLE `store`'),
                    statement('ALTER TABLE `customer` ADD `poolId` int NULL'),
                ],
            }),
        );
        const consent = vi.fn();

        expect(
            await resumeSchemaMigration(project.core as never, mysqlTarget(), {}, file(), ctx(consent)),
        ).toBeNull();
        expect(consent).not.toHaveBeenCalled();
    });

    it('does not check on Postgres or SQLite, which roll the migration back', async () => {
        const target = mysqlTarget('postgres');

        expect(
            await resumeSchemaMigration(project.core as never, target, {}, file(), ctx(vi.fn())),
        ).toBeNull();
        expect(project.core.generateV4UpgradeSchemaMigration).not.toHaveBeenCalled();
    });
});

describe('the upgrade migration files', () => {
    it('knows the classes of the upgrade migrations, and not those of finish or the project', () => {
        expect(isUpgradeMigrationClass('V4Upgrade2Schema1700000000002')).toBe(true);
        expect(isUpgradeMigrationClass('V4UpgradeOrderPricingBackfill1700000000005')).toBe(true);
        expect(isUpgradeMigrationClass('V4UpgradeTimestamptz1700000000000')).toBe(true);
        expect(isUpgradeMigrationClass('V4UpgradeFinish1700000000009')).toBe(false);
        expect(isUpgradeMigrationClass('AddSupplier1690000000000')).toBe(false);
    });

    it('lists the upgrade migrations in order, with what the database applied', () => {
        fs.mkdirSync(migrationsDir, { recursive: true });
        for (const file of [
            '1700000000003-v4-upgrade-3-data.ts',
            '1700000000002-v4-upgrade-2-schema.ts',
            '1700000000002-v4-upgrade-2-schema.ts.orig',
            '1690000000000-add-supplier.ts',
        ]) {
            fs.writeFileSync(path.join(migrationsDir, file), '');
        }

        expect(
            findUpgradeFiles(migrationsDir, ['V4Upgrade2Schema1700000000002']).map(f => [f.part, f.applied]),
        ).toEqual([
            ['2-schema', true],
            ['3-data', false],
        ]);
    });

    it('reads the statements of up()', () => {
        expect(
            upStatements(
                'up() {\n        await queryRunner.query(`A`);\n        await queryRunner.query(`B`);\n}\n' +
                    'public async down(queryRunner) {\n        await queryRunner.query(`C`);\n}',
            ),
        ).toEqual(['await queryRunner.query(`A`);', 'await queryRunner.query(`B`);']);
    });

    it('says how each kind of migration resumes', () => {
        const file = (part: string) =>
            ({ file: `/m/1-v4-upgrade-${part}.ts`, part, timestamp: 1, applied: false }) as never;
        expect(resumeHint('mysql', file('2-schema'))).toContain('generates the migration again');
        expect(resumeHint('postgres', file('2-schema'))).toContain('rolled back');
        expect(resumeHint('mariadb', file('order-pricing-backfill'))).toContain(
            'orders it converted are kept',
        );
        expect(resumeHint('sqlite', file('3-data'))).toContain('skips the data it migrated');
        expect(resumeHint('mysql', file('4-deferred-schema'))).toContain('restore the backup');
        expect(resumeHint('mariadb', file('order-pricing-constraints'))).toContain('have been committed');
        expect(resumeHint('postgres', file('4-deferred-schema'))).toContain('rolled back');
    });
});

describe('the preflight of a v3 database with upgrade migrations which have not run', () => {
    it('does not count them as v3 migrations to run first', async () => {
        const result = await runPreflight({
            db: {
                type: 'sqlite',
                hasTable: () => Promise.resolve(true),
                column: () => Promise.resolve(undefined),
                hasNull: () => Promise.resolve(false),
                tables: () => Promise.resolve(['channel']),
                executedMigrations: () => Promise.resolve(['Init1600000000000']),
            },
            phase: 'v3',
            database: { type: 'sqlite' },
            decisions: { file: 'x', exists: false, decisions: {}, entitiesSource: null },
            config: {
                synchronize: false,
                hasMigrationPatterns: true,
                migrations: { names: ['Init1600000000000', 'V4Upgrade1Prepare1700000000001'] },
            },
            coreVersion: '4.0.0',
        });

        expect(result.findings.map(f => f.code)).not.toContain(PREFLIGHT_CODES.pendingV3Migrations);
        expect(result.pendingMigrations).toEqual(['V4Upgrade1Prepare1700000000001']);
    });
});
