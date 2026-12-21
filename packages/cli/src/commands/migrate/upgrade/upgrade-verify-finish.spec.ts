import { defaultConfig, Logger, mergeConfig } from '@vendure/core';
import { V4UpgradeVerification } from '@vendure/core/upgrade';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as typeorm from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';

import { upgradeFinishDefinition } from './finish/upgrade-finish.command.js';
import { findFinishFile, WarningCollector } from './finish/upgrade-finish.run.js';
import type { UpgradeFinishOutput } from './finish/upgrade-finish.schema.js';
import { upgradeVerifyDefinition } from './verify/upgrade-verify.command.js';
import {
    compareWithPreview,
    VERIFY_CODES,
    verifyCounts,
    verifyFindings,
} from './verify/upgrade-verify.findings.js';
import type { UpgradeVerifyOutput } from './verify/upgrade-verify.schema.js';

const project = vi.hoisted(() => {
    const config: { dbConnectionOptions: Record<string, unknown> } = { dbConnectionOptions: {} };
    // The functions of the project's v4 core that the phases call
    const core: Record<string, unknown> = {};
    return { config, core };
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

let dir: string;
let dbFile: string;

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

/** A v4 database, which keeps the v3 tables of a rolling deployment when `legacy` is set. */
function createDatabase({ legacy }: { legacy: boolean }) {
    const db = new Database(dbFile);
    db.exec(`
        CREATE TABLE "store" ("id" integer PRIMARY KEY);
        CREATE TABLE "product" ("id" integer PRIMARY KEY, "createdAt" datetime NOT NULL);
        CREATE TABLE "order" ("id" integer PRIMARY KEY, "pricingStatus" varchar NOT NULL, "total" integer NOT NULL);
        ${
            legacy
                ? `CREATE TABLE "channel" ("id" integer PRIMARY KEY);
                   CREATE TABLE "v4_seller_channel" ("id" integer PRIMARY KEY);
                   CREATE TABLE "product_variant_price" ("id" integer PRIMARY KEY);
                   CREATE TABLE "product_channels_channel" ("productId" integer, "channelId" integer);`
                : ''
        }
    `);
    db.close();
}

function dropLegacyTables() {
    const db = new Database(dbFile);
    db.exec(`
        DROP TABLE "channel";
        DROP TABLE "v4_seller_channel";
        DROP TABLE "product_variant_price";
        DROP TABLE "product_channels_channel";
    `);
    db.close();
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-verify-'));
    dbFile = path.join(dir, 'shop.sqlite');
    project.config.dbConnectionOptions = { type: 'better-sqlite3', database: dbFile, synchronize: false };
    project.core.verifyV4UpgradeOfDatabase = vi.fn(() => Promise.resolve(cleanVerification()));
    // The functions of generate and run, which a v4 core has too
    project.core.generateMigration = vi.fn();
    project.core.generateV4UpgradeSchemaMigration = vi.fn();
    project.core.generateV4UpgradeFinishMigration = vi.fn(
        (_config: unknown, options: { name: string; outputDir: string }) => {
            const written = path.join(options.outputDir, `1700000000000-${options.name}.ts`);
            fs.mkdirSync(options.outputDir, { recursive: true });
            fs.writeFileSync(written, 'export class V4UpgradeFinish1700000000000 {}');
            return Promise.resolve(written);
        },
    );
    project.core.runMigrations = vi.fn((config: { logger: { warn(message: string): void } }) => {
        dropLegacyTables();
        config.logger.warn('Not applied: 1 v3 price(s) which the PriceLists do not hold.');
        return Promise.resolve(['V4UpgradeFinish1700000000000']);
    });
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

const verify = (input: Record<string, unknown> = {}) =>
    runCommandInHarness(upgradeVerifyDefinition, { dbUrl: `sqlite:${dbFile}`, ...input });

/** Runs finish with the `backup` consent its plan asks for, as a caller that agreed would. */
async function finish(input: Record<string, unknown> = {}) {
    const withDir = { dbUrl: `sqlite:${dbFile}`, outputDir: path.join(dir, 'migrations'), ...input };
    const first = await runCommandInHarness(upgradeFinishDefinition, withDir);
    const need = first.envelope.needs?.find(n => n.kind === 'consent');
    if (!need || need.kind !== 'consent') {
        return first;
    }
    return runCommandInHarness(upgradeFinishDefinition, { ...withDir, [need.consent]: need.digest });
}

describe('vendure migrate upgrade verify', () => {
    it('passes a migrated database, with the follow-ups as info', async () => {
        createDatabase({ legacy: false });

        const { envelope, exitCode } = await verify();

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeVerifyOutput;
        expect(output.phase).toBe('migrated');
        expect(output.findings.map(f => [f.code, f.severity])).toEqual([
            [VERIFY_CODES.rebuildSearchIndex, 'info'],
        ]);
        expect(output.counts).toEqual({
            'channels.after.stores': 2,
            'channels.after.markets': 3,
            'channels.after.salesChannels': 2,
            'channels.after.sellerListings': 0,
            'channels.after.ordersByStore.de': 4,
        });
        // The connection of --db-url, with the options of the config
        expect(project.core.verifyV4UpgradeOfDatabase).toHaveBeenCalledWith(
            expect.objectContaining({
                dbConnectionOptions: expect.objectContaining({ type: 'better-sqlite3', database: dbFile }),
            }),
            { v4Upgrade: {}, v4UpgradeEntities: [] },
        );
    });

    it('fails on a refusal and a schema difference, and warns of SKU conflicts', async () => {
        createDatabase({ legacy: false });
        project.core.verifyV4UpgradeOfDatabase = vi.fn(() =>
            Promise.resolve(
                cleanVerification({
                    schemaChanges: ['ALTER TABLE "order" ADD "x" integer'],
                    dataMigrations: [
                        { check: 'prices', severity: 'refusal', message: 'The prices have not been copied.' },
                        { check: 'stores', severity: 'warning', message: 'Channel(s) 7 have no Store.' },
                    ],
                    skuConflicts: [
                        {
                            isGlobal: true,
                            ownerStoreId: null,
                            ownerStoreCode: null,
                            ownerSellerId: null,
                            sku: 'MUG',
                            variantIds: ['1', '14'],
                        },
                    ],
                }),
            ),
        );

        const { envelope, exitCode } = await verify();

        expect(exitCode).toBe(1);
        expect(envelope.status).toBe('failed');
        const output = envelope.output as UpgradeVerifyOutput;
        expect(output.findings.map(f => [f.code, f.severity])).toEqual([
            [VERIFY_CODES.schemaOutOfSync, 'blocker'],
            [VERIFY_CODES.dataMigrationRefusal, 'blocker'],
            [VERIFY_CODES.dataMigrationWarning, 'warning'],
            [VERIFY_CODES.skuConflicts, 'warning'],
            [VERIFY_CODES.rebuildSearchIndex, 'info'],
        ]);
        expect(output.findings[1].message).toBe('prices: The prices have not been copied.');
        expect(output.findings[3].message).toContain('"MUG" (variants 1, 14)');
    });

    it('names finish while the v3 tables are kept', async () => {
        createDatabase({ legacy: true });

        const output = (await verify()).envelope.output as UpgradeVerifyOutput;

        expect(output.phase).toBe('finish-pending');
        expect(output.legacyTables).toEqual([
            'channel',
            'product_channels_channel',
            'product_variant_price',
            'v4_seller_channel',
        ]);
        expect(output.findings.find(f => f.code === VERIFY_CODES.finishPending)).toMatchObject({
            severity: 'info',
            fix: { path: ['migrate', 'upgrade', 'finish'] },
        });
    });

    it('refuses a v3 database', async () => {
        const db = new Database(dbFile);
        db.exec('CREATE TABLE "channel" ("id" integer PRIMARY KEY)');
        db.close();

        const { envelope } = await verify();

        expect(envelope.error?.code).toBe('migrate.upgrade-verify-not-upgraded');
        expect(project.core.verifyV4UpgradeOfDatabase).not.toHaveBeenCalled();
    });

    it('asks for the v4 packages when the project has v3 ones', async () => {
        createDatabase({ legacy: false });
        project.core.verifyV4UpgradeOfDatabase = undefined;

        const { envelope } = await verify();

        expect(envelope.error?.code).toBe('migrate.upgrade-needs-v4-packages');
    });

    /** Saves the counts of a preview, as `preview --output` does. */
    function savePreview(counts: Record<string, number>) {
        const saved = path.join(dir, 'preview.json');
        fs.writeFileSync(saved, JSON.stringify({ counts }));
        return saved;
    }

    const savedCounts = {
        'channels.before.channels': 3,
        'channels.after.stores': 2,
        'channels.after.markets': 3,
        'channels.after.salesChannels': 2,
        'channels.after.ordersByStore.de': 3,
        'roleAssignments.users': 4,
    };

    it('compares the counts with a saved preview, and warns of a higher count', async () => {
        createDatabase({ legacy: false });
        const saved = savePreview(savedCounts);

        const { envelope, exitCode } = await verify({ compare: saved });

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeVerifyOutput;
        expect(output.comparison).toMatchObject({
            file: saved,
            matches: false,
            compared: 4,
            differences: [{ count: 'channels.after.ordersByStore.de', saved: 3, current: 4 }],
        });
        expect(output.findings.find(f => f.code === VERIFY_CODES.countsDiffer)?.severity).toBe('warning');
        expect(output.findings.find(f => f.code === VERIFY_CODES.countsLost)).toBeUndefined();
    });

    it('fails when a count is lower than the saved preview predicted, and lists the counts', async () => {
        createDatabase({ legacy: false });
        const saved = savePreview({
            ...savedCounts,
            'channels.after.markets': 5,
            'channels.after.ordersByStore.de': 4,
            'channels.after.ordersByStore.fr': 2,
        });

        const { envelope, exitCode } = await verify({ compare: saved });

        expect(exitCode).toBe(1);
        expect(envelope.status).toBe('failed');
        const output = envelope.output as UpgradeVerifyOutput;
        const lost = output.findings.find(f => f.code === VERIFY_CODES.countsLost);
        expect(lost?.severity).toBe('blocker');
        expect(lost?.message).toContain('channels.after.markets 5 in the preview, 3 now');
        expect(lost?.message).toContain('channels.after.ordersByStore.fr 2 in the preview, none now');
        expect(lost?.message).not.toContain('ordersByStore.de');
        expect(output.findings.find(f => f.code === VERIFY_CODES.countsDiffer)).toBeUndefined();
    });

    it('reports a lower and a higher count each with its own finding', async () => {
        createDatabase({ legacy: false });
        const saved = savePreview({
            ...savedCounts,
            'channels.after.markets': 5,
        });

        const { envelope, exitCode } = await verify({ compare: saved });

        expect(exitCode).toBe(1);
        const output = envelope.output as UpgradeVerifyOutput;
        expect(output.findings.find(f => f.code === VERIFY_CODES.countsLost)?.message).toContain(
            'channels.after.markets',
        );
        expect(output.findings.find(f => f.code === VERIFY_CODES.countsDiffer)?.message).toContain(
            'channels.after.ordersByStore.de 3 in the preview, 4 now',
        );
    });

    it('passes when the counts match the saved preview', async () => {
        createDatabase({ legacy: false });
        const saved = savePreview({ ...savedCounts, 'channels.after.ordersByStore.de': 4 });

        const { envelope, exitCode } = await verify({ compare: saved });

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeVerifyOutput;
        expect(output.comparison).toMatchObject({ matches: true, differences: [] });
        expect(output.findings.map(f => f.code)).not.toContain(VERIFY_CODES.countsDiffer);
        expect(output.findings.map(f => f.code)).not.toContain(VERIFY_CODES.countsLost);
    });
});

describe('verifyFindings()', () => {
    const findingsOf = (pendingMigrations: string[], pendingStep: boolean) =>
        verifyFindings({
            state: {
                phase: 'in-progress',
                steps: [{ step: 'order-pricing-backfill', state: pendingStep ? 'pending' : 'done' }],
                next: null,
            },
            pendingMigrations,
            verification: null,
            legacyTables: [],
        });

    it('points at "migrate upgrade run" for the parts of the upgrade that have not run', () => {
        expect(findingsOf([], true)).toEqual([
            expect.objectContaining({
                code: VERIFY_CODES.upgradeIncomplete,
                fix: expect.objectContaining({ path: ['migrate', 'upgrade', 'run'] }),
            }),
        ]);
    });

    it('points at "migrate upgrade run" for pending upgrade migrations, and "migrate run" for others', () => {
        expect(findingsOf(['V4Upgrade3Data1700000000003'], false)[0].fix?.path).toEqual([
            'migrate',
            'upgrade',
            'run',
        ]);
        expect(findingsOf(['AddReviews1700000000009'], false)[0].fix?.path).toEqual(['migrate', 'run']);
    });
});

describe('verifyFindings() of a comparison', () => {
    const comparison = (
        differences: Array<{ count: string; saved: number | null; current: number | null }>,
    ) => ({
        file: 'preview.json',
        matches: false,
        compared: 4,
        differences,
        notCompared: [],
    });
    const findingsOf = (
        differences: Array<{ count: string; saved: number | null; current: number | null }>,
    ) =>
        verifyFindings({
            state: { phase: 'migrated', steps: [], next: null },
            pendingMigrations: [],
            verification: null,
            legacyTables: [],
            comparison: comparison(differences),
        }).filter(f => f.code === VERIFY_CODES.countsLost || f.code === VERIFY_CODES.countsDiffer);

    it('treats a count that the preview predicted as 0 and the database lacks as a warning', () => {
        expect(findingsOf([{ count: 'channels.after.ordersByStore.fr', saved: 0, current: null }])).toEqual([
            expect.objectContaining({ code: VERIFY_CODES.countsDiffer, severity: 'warning' }),
        ]);
    });

    it('treats a count that is new since the preview as a warning', () => {
        expect(findingsOf([{ count: 'channels.after.ordersByStore.fr', saved: null, current: 2 }])).toEqual([
            expect.objectContaining({ code: VERIFY_CODES.countsDiffer, severity: 'warning' }),
        ]);
    });

    it('treats a count that the database lacks as lost', () => {
        expect(findingsOf([{ count: 'channels.after.ordersByStore.fr', saved: 2, current: null }])).toEqual([
            expect.objectContaining({ code: VERIFY_CODES.countsLost, severity: 'blocker' }),
        ]);
    });
});

describe('verifyCounts() and compareWithPreview()', () => {
    it('leaves out the Seller Listings that the preview could not predict', () => {
        const current = verifyCounts({
            stores: 1,
            markets: 1,
            salesChannels: 1,
            sellerListings: 5,
            ordersByStore: {},
        });

        expect(
            compareWithPreview(
                {
                    'channels.after.stores': 1,
                    'channels.after.markets': 1,
                    'channels.after.salesChannels': 1,
                },
                current,
            ),
        ).toMatchObject({ matches: true, compared: 3, differences: [] });
    });

    it('matches nothing when the preview has no counts of the Channels migration', () => {
        expect(
            compareWithPreview({ 'roleAssignments.users': 2 }, { 'channels.after.stores': 1 }),
        ).toMatchObject({ matches: false, compared: 0 });
    });
});

describe('vendure migrate upgrade finish', () => {
    it('asks for the backup consent, then writes and runs the finish migration', async () => {
        createDatabase({ legacy: true });

        const first = await runCommandInHarness(upgradeFinishDefinition, {
            dbUrl: `sqlite:${dbFile}`,
            outputDir: path.join(dir, 'migrations'),
        });
        expect(first.envelope.status).toBe('incomplete');
        expect(first.envelope.needs).toEqual([
            expect.objectContaining({
                kind: 'consent',
                consent: 'backup',
                preview: expect.objectContaining({
                    backupOf: { type: 'better-sqlite3', database: dbFile },
                    legacyTables: expect.arrayContaining(['channel']),
                }),
            }),
        ]);
        expect(project.core.runMigrations).not.toHaveBeenCalled();

        const { envelope, exitCode } = await finish();

        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeFinishOutput;
        expect(output).toMatchObject({
            nothingToDo: false,
            migrationFile: path.join(dir, 'migrations', '1700000000000-v4-upgrade-finish.ts'),
            migrationsRan: ['V4UpgradeFinish1700000000000'],
            notApplied: ['Not applied: 1 v3 price(s) which the PriceLists do not hold.'],
            phase: 'migrated',
            legacyTables: [],
        });
        expect(project.core.generateV4UpgradeFinishMigration).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ name: 'v4-upgrade-finish', outputDir: path.join(dir, 'migrations') }),
        );
    });

    it('does nothing, and asks no consent, once the v3 tables are gone', async () => {
        createDatabase({ legacy: false });

        const { envelope, exitCode } = await runCommandInHarness(upgradeFinishDefinition, {
            dbUrl: `sqlite:${dbFile}`,
        });

        expect(exitCode).toBe(0);
        expect(envelope.output).toMatchObject({ nothingToDo: true, migrationFile: null, migrationsRan: [] });
        expect(project.core.generateV4UpgradeFinishMigration).not.toHaveBeenCalled();
        expect(project.core.runMigrations).not.toHaveBeenCalled();
    });

    it('refuses while verify finds a blocker, and writes nothing', async () => {
        createDatabase({ legacy: true });
        project.core.verifyV4UpgradeOfDatabase = vi.fn(() =>
            Promise.resolve(
                cleanVerification({
                    dataMigrations: [
                        { check: 'role-assignments', severity: 'refusal', message: 'Not migrated.' },
                    ],
                }),
            ),
        );

        const { envelope, exitCode } = await finish();

        expect(exitCode).toBe(1);
        expect(envelope.status).toBe('failed');
        expect((envelope.output as UpgradeFinishOutput).findings).toContainEqual(
            expect.objectContaining({ code: VERIFY_CODES.dataMigrationRefusal, severity: 'blocker' }),
        );
        expect(project.core.generateV4UpgradeFinishMigration).not.toHaveBeenCalled();
        expect(project.core.runMigrations).not.toHaveBeenCalled();
    });

    it('refuses a database on which the upgrade has not run', async () => {
        createDatabase({ legacy: true });
        // Without the record of the Seller detection, the Channels have not been migrated
        const db = new Database(dbFile);
        db.exec('DROP TABLE "v4_seller_channel"');
        db.close();

        const { envelope } = await finish();

        expect(envelope.error?.code).toBe('migrate.upgrade-finish-not-ready');
    });

    it('says so when the migrations of the config do not load the finish migration, and does not write it again', async () => {
        createDatabase({ legacy: true });
        project.core.runMigrations = vi.fn(() => Promise.resolve([]));

        const first = await finish();

        expect(first.envelope.error?.code).toBe('migrate.upgrade-finish-not-loaded');
        expect(first.envelope.error?.message).toContain('1700000000000-v4-upgrade-finish.ts');

        await finish();
        expect(project.core.generateV4UpgradeFinishMigration).toHaveBeenCalledTimes(1);
    });

    it('fails when the removal keeps v3 tables, and lists them', async () => {
        createDatabase({ legacy: true });
        project.core.runMigrations = vi.fn((config: { logger: WarningCollector }) => {
            config.logger.warn('Kept the v3 table channel: supplier still refers to it.');
            return Promise.resolve(['V4UpgradeFinish1700000000000']);
        });

        const { envelope, exitCode } = await finish();

        expect(exitCode).toBe(1);
        expect(envelope.status).toBe('failed');
        expect(envelope.output).toMatchObject({
            phase: 'finish-pending',
            notApplied: ['Kept the v3 table channel: supplier still refers to it.'],
            legacyTables: expect.arrayContaining(['channel']),
        });
    });

    it('runs a finish migration that the config loads and the database has not applied, without writing one', async () => {
        createDatabase({ legacy: true });
        const built = path.join(dir, 'dist-migrations');
        fs.mkdirSync(built);
        fs.writeFileSync(
            path.join(built, '1700000000000-v4-upgrade-finish.js'),
            'exports.V4UpgradeFinish1700000000000 = class V4UpgradeFinish1700000000000 {\n' +
                '    async up() {}\n' +
                '    async down() {}\n' +
                '};\n',
        );
        project.config.dbConnectionOptions.migrations = [path.join(built, '*.js')];

        const { envelope, exitCode } = await finish();

        expect(exitCode).toBe(0);
        expect(envelope.output).toMatchObject({
            migrationFile: null,
            migrationsRan: ['V4UpgradeFinish1700000000000'],
            phase: 'migrated',
        });
        expect(project.core.generateV4UpgradeFinishMigration).not.toHaveBeenCalled();
    });
});

describe('WarningCollector', () => {
    it('receives the warnings of the helpers once the config is merged', () => {
        const collector = new WarningCollector();
        const config = mergeConfig(defaultConfig, { logger: collector });
        Logger.useLogger(config.logger);
        try {
            Logger.warn('Not applied: 1 assignment');
            Logger.info('Dropped the v3 Channel tables');
        } finally {
            Logger.useLogger(defaultConfig.logger);
        }

        expect(config.logger).toBe(collector);
        expect(collector.warnings).toEqual(['Not applied: 1 assignment']);
    });
});

describe('findFinishFile()', () => {
    it('finds the finish migration that the database has not applied', () => {
        const folder = path.join(dir, 'migrations');
        fs.mkdirSync(folder);
        for (const name of [
            '1700000000000-v4-upgrade-finish.ts',
            '1800000000000-v4-upgrade-finish.ts',
            'x.ts',
        ]) {
            fs.writeFileSync(path.join(folder, name), '');
        }

        expect(findFinishFile(folder, ['V4UpgradeFinish1700000000000'])).toBe(
            path.join(folder, '1800000000000-v4-upgrade-finish.ts'),
        );
        expect(
            findFinishFile(folder, ['V4UpgradeFinish1700000000000', 'V4UpgradeFinish1800000000000']),
        ).toBeUndefined();
        expect(findFinishFile(path.join(dir, 'missing'), [])).toBeUndefined();
    });
});
