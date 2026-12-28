import type { V4UpgradeVerification } from '@vendure/core/upgrade';
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as typeorm from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';

import type { Finding } from './preflight.js';
import { upgradeRehearseDefinition } from './rehearse/upgrade-rehearse.command.js';
import { REHEARSE_CODES } from './rehearse/upgrade-rehearse.findings.js';
import { formatUpgradeRehearse } from './rehearse/upgrade-rehearse.render.js';
import type { UpgradeRehearseOutput } from './rehearse/upgrade-rehearse.schema.js';
import { upgradeRunDefinition } from './run/upgrade-run.command.js';
import { findUpgradeFiles } from './upgrade-files.js';
import { VERIFY_CODES } from './verify/upgrade-verify.findings.js';

const project = vi.hoisted(() => {
    const config: { dbConnectionOptions: Record<string, unknown> } = { dbConnectionOptions: {} };
    // The functions of the project's v4 core that the phases call
    const core: Record<string, unknown> = {};
    // What the previews of the copy before the upgrade find
    const previews: {
        findings: Finding[];
        counts: Record<string, number>;
        previews: Record<string, unknown>;
    } = { findings: [], counts: {}, previews: {} };
    return { config, core, previews };
});

vi.mock('../migration-project.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../migration-project.js')>()),
    openMigrationProject: () =>
        Promise.resolve({ config: project.config, resolvedBy: 'test', projectDir: '/' }),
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
    readPreviews: () =>
        Promise.resolve({
            findings: project.previews.findings,
            counts: project.previews.counts,
            previews: project.previews.previews,
        }),
}));

let dir: string;
/** The database of the Vendure config, which a rehearsal never touches. */
let configuredFile: string;
/** The copy, which `--db-url` names. */
let copyFile: string;
let migrationsDir: string;
/** What the fake core did, in order. */
let events: string[];
/** The database that each call of the fake core was given. */
let databasesUsed: string[];

const PARTS = ['1-prepare', '2-schema', '3-data', '4-deferred-schema', 'order-pricing-backfill'];
const className = (part: string, timestamp: number) =>
    `V4Upgrade${part
        .split('-')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join('')}${timestamp}`;

const hashOf = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** A v3 database: Channels, and Orders without the v4 pricing columns. */
function createV3Database(file: string) {
    const db = new Database(file);
    db.exec(`
        CREATE TABLE "channel" ("id" integer PRIMARY KEY);
        CREATE TABLE "product" ("id" integer PRIMARY KEY, "createdAt" datetime NOT NULL);
        CREATE TABLE "order" ("id" integer PRIMARY KEY, "subTotal" integer NOT NULL);
        INSERT INTO "order" ("id", "subTotal") VALUES (1, 100), (2, 200);
    `);
    db.close();
}

/** What the upgrade migrations leave: v4 tables, and the v3 ones only with `rolling`. */
function upgradeDatabase(file: string, { rolling }: { rolling: boolean }) {
    const db = new Database(file);
    db.exec(`
        CREATE TABLE IF NOT EXISTS "store" ("id" integer PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS "v4_seller_channel" ("id" integer PRIMARY KEY);
        DROP TABLE "order";
        CREATE TABLE "order" ("id" integer PRIMARY KEY, "pricingStatus" varchar NOT NULL, "total" integer NOT NULL);
        ${rolling ? '' : 'DROP TABLE "channel"; DROP TABLE "v4_seller_channel";'}
    `);
    db.close();
}

function recordMigration(file: string, name: string) {
    const db = new Database(file);
    db.exec(
        'CREATE TABLE IF NOT EXISTS "migrations" ("id" integer PRIMARY KEY AUTOINCREMENT, "timestamp" bigint NOT NULL, "name" varchar NOT NULL)',
    );
    db.prepare('INSERT INTO "migrations" ("timestamp", "name") VALUES (?, ?)').run(
        Number(/\d+$/.exec(name)![0]),
        name,
    );
    db.close();
}

function executedMigrations(file: string): string[] {
    const db = new Database(file);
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

const databaseOf = (config: unknown) =>
    (config as { dbConnectionOptions: { database: string } }).dbConnectionOptions.database;

/** The generator: one file per part, as `generateMigration()` writes them. */
function generateMigration(
    config: unknown,
    options: { outputDir: string; v4Upgrade?: { rolling?: boolean } },
) {
    databasesUsed.push(databaseOf(config));
    fs.mkdirSync(options.outputDir, { recursive: true });
    PARTS.filter(part => !(options.v4Upgrade?.rolling && part === '4-deferred-schema')).forEach((part, i) => {
        const timestamp = 1700000000001 + i;
        fs.writeFileSync(
            path.join(options.outputDir, `${timestamp}-v4-upgrade-${part}.ts`),
            `export class ${className(part, timestamp)} {}\n`,
        );
    });
    return Promise.resolve(path.join(options.outputDir, '1700000000002-v4-upgrade-2-schema.ts'));
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * `runMigrations()` on the database it is given: runs the upgrade migrations of the folder that
 * have not run, in order, and records each, and then the finish migration, if one was written.
 * An `onMigration` that throws stops it, as it does with the real one.
 */
function runMigrations() {
    return vi.fn(
        async (
            config: unknown,
            options?: { onMigration?: (event: { migration: string; state: string }) => void },
        ) => {
            const file = databaseOf(config);
            databasesUsed.push(file);
            const executed = executedMigrations(file);
            const ran: string[] = [];
            for (const upgradeFile of findUpgradeFiles(migrationsDir, executed).filter(f => !f.applied)) {
                const name = className(upgradeFile.part, upgradeFile.timestamp);
                options?.onMigration?.({ migration: name, state: 'started' });
                if (upgradeFile.part === 'order-pricing-backfill') {
                    await delay(25);
                }
                events.push(`ran:${upgradeFile.part}`);
                recordMigration(file, name);
                options?.onMigration?.({ migration: name, state: 'done' });
                ran.push(name);
                if (upgradeFile.part === '3-data') {
                    upgradeDatabase(file, {
                        rolling: !fs.readdirSync(migrationsDir).some(f => f.includes('4-deferred')),
                    });
                }
            }
            const finish = fs.readdirSync(migrationsDir).find(f => f.endsWith('v4-upgrade-finish.ts'));
            if (finish && !executed.includes('V4UpgradeFinish1700000000100')) {
                recordMigration(file, 'V4UpgradeFinish1700000000100');
                const db = new Database(file);
                db.exec('DROP TABLE "channel"; DROP TABLE "v4_seller_channel";');
                db.close();
                events.push('ran:finish');
                ran.push('V4UpgradeFinish1700000000100');
            }
            return ran;
        },
    );
}

/** The checks of a cleanly upgraded database. */
function cleanVerification(overrides: Partial<V4UpgradeVerification> = {}): V4UpgradeVerification {
    return {
        schemaChanges: [],
        deferredSchemaChanges: [],
        timestampColumns: 0,
        dataMigrations: [],
        counts: { stores: 2, markets: 3, salesChannels: 2, sellerListings: 0, ordersByStore: { de: 4 } },
        skuConflicts: [],
        ...overrides,
    };
}

/** The counts that the preview predicts for what `cleanVerification()` finds. */
const PREDICTED_COUNTS = {
    'channels.after.stores': 2,
    'channels.after.markets': 3,
    'channels.after.salesChannels': 2,
    'channels.after.sellerListings': 0,
    'channels.after.ordersByStore.de': 4,
    'orderPricing.orders': 2,
};

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-rehearse-'));
    configuredFile = path.join(dir, 'shop.sqlite');
    copyFile = path.join(dir, 'shop-copy.sqlite');
    migrationsDir = path.join(dir, 'migrations');
    events = [];
    databasesUsed = [];
    project.config.dbConnectionOptions = {
        type: 'better-sqlite3',
        database: configuredFile,
        synchronize: false,
    };
    project.previews.findings = [];
    project.previews.counts = { ...PREDICTED_COUNTS };
    project.previews.previews = {
        orderPricing: {
            orders: 2,
            detachedShippingLines: 1,
            detachedOrderLines: 2,
            detachedSurcharges: 0,
            v38: { ran: true, rescaledLines: 0 },
            v39QuoteColumns: false,
            upgradePlugin: { missing: [], stagedOrders: 0 },
        },
    };
    createV3Database(configuredFile);
    createV3Database(copyFile);
    project.core.verifyV4UpgradeOfDatabase = vi.fn((config: unknown) => {
        databasesUsed.push(databaseOf(config));
        return Promise.resolve(cleanVerification());
    });
    project.core.generateMigration = vi.fn(generateMigration);
    project.core.generateV4UpgradeSchemaMigration = vi.fn();
    project.core.generateV4UpgradeFinishMigration = vi.fn(
        (config: unknown, options: { name: string; outputDir: string }) => {
            databasesUsed.push(databaseOf(config));
            const written = path.join(options.outputDir, `1700000000100-${options.name}.ts`);
            fs.writeFileSync(written, 'export class V4UpgradeFinish1700000000100 {}');
            return Promise.resolve(written);
        },
    );
    project.core.runMigrations = runMigrations();
    project.core.previewOrderPricingBackfillOfDatabase = vi.fn((config: unknown) => {
        databasesUsed.push(databaseOf(config));
        events.push('estimate');
        return Promise.resolve({
            ordersToBackfill: 500,
            result: { detachedShippingLines: 3, detachedOrderLines: 4, detachedSurcharges: 0 },
            sample: { orders: 500, seconds: 1, workers: 4 },
            estimatedSeconds: 2,
        });
    });
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

const baseInput = () => ({ dbUrl: `sqlite:${copyFile}`, out: migrationsDir });

/** Runs rehearse with the consent its plan asks for, as a caller that agreed would. */
async function rehearse(input: Record<string, unknown> = {}) {
    const withDir = { ...baseInput(), ...input };
    const first = await runCommandInHarness(upgradeRehearseDefinition, withDir);
    const consents = (first.envelope.needs ?? []).flatMap(need =>
        need.kind === 'consent' ? [[need.consent, need.digest] as const] : [],
    );
    if (!consents.length) {
        return first;
    }
    return runCommandInHarness(upgradeRehearseDefinition, { ...withDir, ...Object.fromEntries(consents) });
}

describe('vendure migrate upgrade rehearse', () => {
    it('asks for the consent that the database is a copy, and runs nothing before it is given', async () => {
        const first = await runCommandInHarness(upgradeRehearseDefinition, baseInput());

        expect(first.envelope.status).toBe('incomplete');
        expect(first.envelope.needs).toEqual([
            expect.objectContaining({
                kind: 'consent',
                consent: 'rehearseCopy',
                preview: expect.objectContaining({
                    copy: expect.objectContaining({ type: 'better-sqlite3', database: copyFile }),
                    notTheDatabaseOf: expect.objectContaining({ database: configuredFile }),
                }),
            }),
        ]);
        expect(project.core.generateMigration).not.toHaveBeenCalled();
        expect(project.core.runMigrations).not.toHaveBeenCalled();
    });

    it('upgrades the copy, estimates the backfill before it runs and measures it', async () => {
        const { envelope, exitCode } = await rehearse();

        expect(exitCode, JSON.stringify(envelope.error ?? envelope.output)).toBe(0);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output).toMatchObject({
            database: { type: 'better-sqlite3', database: copyFile },
            nothingToDo: false,
            rolling: false,
            finish: null,
        });
        expect(output.migrationsRan.map(name => name.replace(/\d+$/, ''))).toEqual([
            'V4Upgrade1Prepare',
            'V4Upgrade2Schema',
            'V4Upgrade3Data',
            'V4Upgrade4DeferredSchema',
            'V4UpgradeOrderPricingBackfill',
        ]);
        expect(output.migrationSeconds.map(m => m.migration.replace(/\d+$/, ''))).toEqual([
            'V4Upgrade1Prepare',
            'V4Upgrade2Schema',
            'V4Upgrade3Data',
            'V4Upgrade4DeferredSchema',
            'V4UpgradeOrderPricingBackfill',
        ]);
        // Taken after the schema and the data migrations, and before the backfill
        expect(events).toEqual([
            'ran:1-prepare',
            'ran:2-schema',
            'ran:3-data',
            'ran:4-deferred-schema',
            'estimate',
            'ran:order-pricing-backfill',
        ]);
        expect(output.orderPricing).toMatchObject({
            orders: 500,
            detachedShippingLines: 3,
            detachedOrderLines: 4,
            detachedSurcharges: 0,
            estimate: { seconds: 2, secondsPer1000Orders: 4, sampleOrders: 500, workers: 4 },
            measured: { seconds: expect.any(Number), secondsPer1000Orders: expect.any(Number) },
        });
        const { seconds, secondsPer1000Orders } = output.orderPricing!.measured!;
        expect(seconds).toBeGreaterThanOrEqual(0.02);
        expect(secondsPer1000Orders).toBeCloseTo((seconds / 500) * 1000, 2);
        expect(output.verify).toMatchObject({
            phase: 'migrated',
            schemaChanges: [],
            comparison: { file: 'the copy, before the upgrade', matches: true },
        });
        expect(project.core.previewOrderPricingBackfillOfDatabase).toHaveBeenCalledWith(
            expect.anything(),
            {},
        );
    });

    it('never opens the database of the config: the file is the same, and so is every connection', async () => {
        const before = hashOf(configuredFile);

        const { exitCode } = await rehearse();

        expect(exitCode).toBe(0);
        expect(hashOf(configuredFile)).toBe(before);
        // The configured database is still v3, and has no migrations table
        expect(executedMigrations(configuredFile)).toEqual([]);
        const db = new Database(configuredFile);
        const tables = (db.prepare('SELECT name FROM sqlite_master').all() as Array<{ name: string }>).map(
            row => row.name,
        );
        db.close();
        expect(tables).not.toContain('store');
        expect(tables).not.toContain('migrations');
        // Every call of the core of the project got the copy
        // The generator, the two runs of the migrations around the estimate, and the checks
        expect(databasesUsed).toEqual([copyFile, copyFile, copyFile, copyFile, copyFile]);
        // The copy was upgraded
        expect(executedMigrations(copyFile)).toHaveLength(5);
    });

    it('never opens the database of the config, when the config has options for a server', async () => {
        project.config.dbConnectionOptions = {
            type: 'better-sqlite3',
            database: configuredFile,
            synchronize: false,
            logging: true,
            extra: { busyTimeout: 1000 },
        };
        const before = hashOf(configuredFile);

        await rehearse();

        expect(hashOf(configuredFile)).toBe(before);
        expect(new Set(databasesUsed)).toEqual(new Set([copyFile]));
        // The options of the config other than where the database is are kept
        expect(project.core.runMigrations).toHaveBeenCalledWith(
            expect.objectContaining({
                dbConnectionOptions: expect.objectContaining({ logging: true, database: copyFile }),
            }),
            expect.anything(),
        );
    });

    describe('when the copy is the database of the config', () => {
        it.each([
            ['the same path', () => `sqlite:${configuredFile}`],
            ['a relative path', () => `sqlite:${path.relative(process.cwd(), configuredFile)}`],
            [
                'a symbolic link',
                () => {
                    const link = path.join(dir, 'link.sqlite');
                    fs.symlinkSync(configuredFile, link);
                    return `sqlite:${link}`;
                },
            ],
            [
                'a hard link',
                () => {
                    const link = path.join(dir, 'hard.sqlite');
                    fs.linkSync(configuredFile, link);
                    return `sqlite:${link}`;
                },
            ],
        ])('refuses %s before it asks for a consent', async (_name, dbUrl) => {
            const before = hashOf(configuredFile);

            const { envelope, exitCode } = await runCommandInHarness(upgradeRehearseDefinition, {
                ...baseInput(),
                dbUrl: dbUrl(),
            });

            expect(exitCode).toBe(1);
            expect(envelope.status).toBe('error');
            expect(envelope.error?.code).toBe('migrate.upgrade-rehearse-same-database');
            expect(envelope.needs).toBeUndefined();
            expect(hashOf(configuredFile)).toBe(before);
            expect(project.core.generateMigration).not.toHaveBeenCalled();
            expect(project.core.runMigrations).not.toHaveBeenCalled();
        });

        it('refuses a Postgres URL of the database of the config, also with another user', async () => {
            project.config.dbConnectionOptions = {
                type: 'postgres',
                host: 'db.example.com',
                port: 5432,
                username: 'vendure',
                password: 'secret',
                database: 'shop',
                synchronize: false,
            };

            const { envelope } = await runCommandInHarness(upgradeRehearseDefinition, {
                ...baseInput(),
                dbUrl: 'postgres://other:pw@db.example.com/shop',
            });

            // The server does not exist: the refusal came before any connection was tried
            expect(envelope.error?.code).toBe('migrate.upgrade-rehearse-same-database');
            expect(envelope.error?.message).toContain('postgres, db.example.com:5432, shop');
            expect(envelope.error?.message).not.toContain('secret');
        });

        it('does not run either, when it is given the consent of another copy', async () => {
            const consent = await runCommandInHarness(upgradeRehearseDefinition, baseInput());
            const need = consent.envelope.needs!.find(n => n.kind === 'consent')!;
            const before = hashOf(configuredFile);

            const { envelope } = await runCommandInHarness(upgradeRehearseDefinition, {
                ...baseInput(),
                dbUrl: `sqlite:${configuredFile}`,
                [(need as { consent: string }).consent]: (need as { digest: string }).digest,
            });

            expect(envelope.error?.code).toBe('migrate.upgrade-rehearse-same-database');
            expect(hashOf(configuredFile)).toBe(before);
            expect(project.core.runMigrations).not.toHaveBeenCalled();
        });
    });

    it('reports that the estimate is not available, and measures the backfill', async () => {
        project.core.previewOrderPricingBackfillOfDatabase = vi.fn(() =>
            Promise.reject(new Error('v38RescaleRan is not set')),
        );

        const { envelope, exitCode } = await rehearse();

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output.orderPricing).toMatchObject({
            orders: 2,
            // Without the estimate, the count of the preview before the upgrade
            detachedShippingLines: 1,
            detachedOrderLines: 2,
            estimate: null,
            measured: { seconds: expect.any(Number) },
        });
        expect(output.findings).toContainEqual(
            expect.objectContaining({
                code: REHEARSE_CODES.estimateUnavailable,
                severity: 'warning',
                message: expect.stringContaining('v38RescaleRan is not set'),
            }),
        );
        expect(output.verify?.phase).toBe('migrated');
    });

    it('gives the estimate the options of the decisions file', async () => {
        fs.writeFileSync(
            path.join(dir, 'decisions.json'),
            JSON.stringify({ v38RescaleRan: true, importedOrders: 'none' }),
        );

        await rehearse({ decisions: path.join(dir, 'decisions.json'), sampleOrders: 100 });

        expect(project.core.previewOrderPricingBackfillOfDatabase).toHaveBeenCalledWith(expect.anything(), {
            v38RescaleRan: true,
            isImportedOrder: expect.any(Function),
            sampleOrders: 100,
        });
    });

    it('takes a database from before Vendure 3.8 to have run no rescale', async () => {
        (project.previews.previews.orderPricing as { v38: { ran: boolean } }).v38.ran = false;

        await rehearse();

        expect(project.core.previewOrderPricingBackfillOfDatabase).toHaveBeenCalledWith(expect.anything(), {
            v38RescaleRan: false,
        });
    });

    it('has no backfill to estimate or time on a copy without orders', async () => {
        // The generator writes no order pricing files for a database without v3 orders
        project.core.generateMigration = vi.fn((config: unknown, options: { outputDir: string }) => {
            fs.mkdirSync(options.outputDir, { recursive: true });
            ['1-prepare', '2-schema', '3-data', '4-deferred-schema'].forEach((part, i) => {
                const timestamp = 1700000000001 + i;
                fs.writeFileSync(
                    path.join(options.outputDir, `${timestamp}-v4-upgrade-${part}.ts`),
                    `export class ${className(part, timestamp)} {}\n`,
                );
            });
            databasesUsed.push(databaseOf(config));
            return Promise.resolve('');
        });

        const { envelope, exitCode } = await rehearse();

        expect(exitCode).toBe(0);
        expect((envelope.output as UpgradeRehearseOutput).orderPricing).toBeNull();
        expect(project.core.previewOrderPricingBackfillOfDatabase).not.toHaveBeenCalled();
    });

    it('runs finish after a rolling upgrade, and checks the copy once the v3 tables are gone', async () => {
        const { envelope, exitCode } = await rehearse({ rolling: true });

        expect(exitCode, JSON.stringify(envelope.error ?? envelope.output)).toBe(0);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output.rolling).toBe(true);
        expect(output.finish).toMatchObject({
            migrationFile: expect.stringMatching(/v4-upgrade-finish\.ts$/),
            migrationsRan: ['V4UpgradeFinish1700000000100'],
        });
        expect(events.at(-1)).toBe('ran:finish');
        expect(output.verify).toMatchObject({ phase: 'migrated', legacyTables: [] });
        expect(new Set(databasesUsed)).toEqual(new Set([copyFile]));
    });

    it('warns when the counts of the copy are higher than the preview of the copy', async () => {
        project.previews.counts = { ...PREDICTED_COUNTS, 'channels.after.stores': 1 };

        const { envelope, exitCode } = await rehearse();

        // A higher count is a warning of verify, as it is there: the rehearsal still succeeds
        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output.verify?.comparison).toMatchObject({
            file: 'the copy, before the upgrade',
            matches: false,
            differences: [{ count: 'channels.after.stores', saved: 1, current: 2 }],
        });
        expect(output.findings).toContainEqual(
            expect.objectContaining({ code: VERIFY_CODES.countsDiffer, severity: 'warning' }),
        );
    });

    it('fails when the counts of the copy are lower than the preview of the copy', async () => {
        project.previews.counts = { ...PREDICTED_COUNTS, 'channels.after.stores': 5 };

        const { envelope, exitCode } = await rehearse();

        // A lower count is a blocker of verify, as it is there: the upgrade lost rows of the copy
        expect(exitCode).toBe(1);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output.verify?.comparison).toMatchObject({
            file: 'the copy, before the upgrade',
            matches: false,
            differences: [{ count: 'channels.after.stores', saved: 5, current: 2 }],
        });
        expect(output.findings).toContainEqual(
            expect.objectContaining({ code: VERIFY_CODES.countsLost, severity: 'blocker' }),
        );
    });

    it('declares the consents of the steps it runs', () => {
        expect(Object.keys(upgradeRehearseDefinition.consents ?? {}).sort()).toEqual(
            ['regenerateSchema', 'rehearseCopy'].sort(),
        );
        // The schema migration of run, which asks for a consent when an earlier run stopped part way
        expect(Object.keys(upgradeRunDefinition.consents ?? {})).toContain('regenerateSchema');
    });

    it('checks the copy after finish refused, and fails on what verify finds', async () => {
        // finish refuses on a blocker of the checks it makes before it writes its migration
        project.core.verifyV4UpgradeOfDatabase = vi.fn(() =>
            Promise.resolve(
                cleanVerification({
                    dataMigrations: [
                        { check: 'prices', severity: 'refusal', message: 'The prices have not been copied.' },
                    ],
                }),
            ),
        );

        const { envelope, exitCode } = await rehearse({ rolling: true });

        expect(exitCode).toBe(1);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output.rolling).toBe(true);
        expect(output.finish).toEqual({ migrationFile: null, migrationsRan: [], notApplied: [] });
        expect(output.verify).toMatchObject({ phase: 'finish-pending' });
        expect(output.findings).toContainEqual(
            expect.objectContaining({ code: VERIFY_CODES.dataMigrationRefusal, severity: 'blocker' }),
        );
        expect(project.core.generateV4UpgradeFinishMigration).not.toHaveBeenCalled();
    });

    it('fails when the checks of verify find a refusal', async () => {
        project.core.verifyV4UpgradeOfDatabase = vi.fn(() =>
            Promise.resolve(
                cleanVerification({
                    dataMigrations: [
                        { check: 'prices', severity: 'refusal', message: 'The prices have not been copied.' },
                    ],
                }),
            ),
        );

        const { envelope, exitCode } = await rehearse();

        expect(exitCode).toBe(1);
        expect(envelope.status).toBe('failed');
        expect((envelope.output as UpgradeRehearseOutput).findings).toContainEqual(
            expect.objectContaining({ code: VERIFY_CODES.dataMigrationRefusal, severity: 'blocker' }),
        );
    });

    it('runs nothing while a decision is open, and asks a person for it', async () => {
        project.previews.findings = [
            {
                code: 'customer-pools',
                severity: 'decision',
                message: 'Customers of the tenants share an email address.',
            },
        ];

        const { envelope } = await rehearse();

        expect(envelope.status).toBe('incomplete');
        expect(envelope.needs).toEqual([
            expect.objectContaining({ kind: 'person', action: 'decide', code: 'customer-pools' }),
        ]);
        expect(project.core.generateMigration).not.toHaveBeenCalled();
        expect(project.core.runMigrations).not.toHaveBeenCalled();
    });

    it('continues an upgrade of the copy that stopped, and compares nothing with a preview', async () => {
        await rehearse();
        // The copy has been upgraded: a second rehearsal checks it
        const { envelope, exitCode } = await rehearse();

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeRehearseOutput;
        expect(output).toMatchObject({ nothingToDo: true, migrationsRan: [], orderPricing: null });
        expect(output.findings).toContainEqual(
            expect.objectContaining({ code: REHEARSE_CODES.alreadyUpgraded, severity: 'info' }),
        );
        expect(output.verify?.comparison).toBeUndefined();
    });

    it('asks for the v4 packages when the project has v3 ones', async () => {
        project.core.previewOrderPricingBackfillOfDatabase = undefined;

        const { envelope } = await rehearse();

        expect(envelope.error?.code).toBe('migrate.upgrade-needs-v4-packages');
        expect(project.core.generateMigration).not.toHaveBeenCalled();
    });

    it('reports the failure of a migration with how to continue', async () => {
        project.core.runMigrations = vi.fn((_config: unknown, options?: any) => {
            options?.onMigration?.({ migration: className('2-schema', 1700000000002), state: 'started' });
            return Promise.reject(new Error('Deadlock found when trying to get lock'));
        });

        const { envelope, exitCode } = await rehearse();

        expect(exitCode).toBe(1);
        expect(envelope.error?.code).toBe('migrate.upgrade-run-failed');
        expect(project.core.previewOrderPricingBackfillOfDatabase).not.toHaveBeenCalled();
    });
});

describe('the rehearsal output', () => {
    const output = (detachedShippingLines: number): UpgradeRehearseOutput => ({
        database: { type: 'sqlite', database: 'copy.sqlite' },
        nothingToDo: false,
        rolling: false,
        generated: [],
        migrationsRan: [],
        migrationSeconds: [],
        finish: null,
        orderPricing: {
            orders: 5,
            detachedShippingLines,
            detachedOrderLines: 0,
            detachedSurcharges: 0,
            estimate: null,
            measured: null,
        },
        log: [],
        verify: null,
        findings: [],
    });

    it('names the rows of no order that the backfill converts, when there are any', () => {
        expect(formatUpgradeRehearse(output(2))).toContain(
            'Order pricing backfill, 5 orders and the rows of no order (2 shipping lines):',
        );
        expect(formatUpgradeRehearse(output(0))).toContain('Order pricing backfill, 5 orders:');
    });
});
