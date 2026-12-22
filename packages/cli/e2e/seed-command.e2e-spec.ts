/**
 * E2E tests for `vendure seed`. Each runs through the command host against a project with a
 * SQLite database, the way the CLI runs it. Two tests run the built CLI (`dist/cli.js`).
 */
import type { CommandEnvelope } from '@vendure/common/lib/command';
import { CREATE_RECORD_PATH } from '@vendure/common/lib/create-record';
import { restoredSeedSentinels } from '@vendure/common/lib/seed-sentinel';
import * as fs from 'fs-extra';
import { spawnSync } from 'node:child_process';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../src/command-host/__tests__/command-harness.js';
import { CLI_SEED_PACKS } from '../src/commands/seed/cli-seed-packs.js';
import { seedDefinition } from '../src/commands/seed/seed.command.js';

import { config } from './fixtures/seed-project/src/vendure-config.js';

const PROJECT_DIR = path.join(import.meta.dirname, 'fixtures', 'seed-project');
const DB_PATH = path.join(PROJECT_DIR, 'seed.db');
const PRISTINE_DB_PATH = path.join(PROJECT_DIR, 'seed.pristine.db');
const RECORD_PATH = path.join(PROJECT_DIR, CREATE_RECORD_PATH);
const BROKEN_CONFIG = './src/vendure-config-broken.ts';
const NEW_PLUGIN_CONFIG = './src/vendure-config-new-plugin.ts';

const UK = { preset: 'uk', options: {} };
const SOURCE = { type: 'package', package: './seed-pack', version: '1.0.0' };
const SHOP = { name: 'shop', source: SOURCE, answers: { locations: ['Berlin'] } };
const DEMO = { name: 'demo', source: SOURCE, answers: {} };

/**
 * Runs `vendure seed --json` with the built CLI in a new process. Vendure keeps the plugins of its
 * first bootstrap for the life of a process, so a test about whether a run starts Vendure, with a
 * config whose plugin fails, needs a process of its own.
 */
function seedInProcess(args: string[]): { envelope: CommandEnvelope; exitCode: number | null } {
    const cliPath = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
    const result = spawnSync(process.execPath, [cliPath, 'seed', ...args, '--json'], {
        cwd: PROJECT_DIR,
        encoding: 'utf-8',
        timeout: 60_000,
    });
    try {
        return { envelope: JSON.parse(result.stdout) as CommandEnvelope, exitCode: result.status };
    } catch {
        throw new Error(
            `vendure seed printed no JSON (exit ${String(result.status)}, ${String(result.error ?? '')}): ${result.stderr}`,
        );
    }
}

function seed(input: Record<string, unknown>) {
    return runCommandInHarness(seedDefinition, input, { projectRoot: PROJECT_DIR });
}

async function writeRecord(parts: { regions?: unknown[]; structure?: unknown; sampleData?: unknown }) {
    await fs.outputJson(RECORD_PATH, {
        version: 2,
        createdWith: '4.0.0',
        packageManager: 'npm',
        seed: { regions: [], structure: null, sampleData: null, ...parts },
        storefront: null,
        agents: [],
    });
}

async function execute(sql: string, ...params: unknown[]): Promise<void> {
    const Database: any = (await import('better-sqlite3')).default;
    const db = new Database(DB_PATH);
    try {
        db.prepare(sql).run(...params);
    } finally {
        db.close();
    }
}

async function sentinels(): Promise<Record<string, any>> {
    const rows = await query("SELECT key, value FROM settings_store_entry WHERE key LIKE 'vendure.seed.%'");
    return Object.fromEntries(rows.map(row => [row.key.replace('vendure.seed.', ''), JSON.parse(row.value)]));
}

/** Opens the seeded database read-only, to check what a run wrote. */
async function query<T = any>(sql: string): Promise<T[]> {
    const Database: any = (await import('better-sqlite3')).default;
    const db = new Database(DB_PATH, { readonly: true });
    try {
        return db.prepare(sql).all() as T[];
    } finally {
        db.close();
    }
}

describe('Seed command E2E', { timeout: 120_000 }, () => {
    let originalCwd: string;

    beforeAll(async () => {
        originalCwd = process.cwd();
        process.chdir(PROJECT_DIR);
        await fs.remove(DB_PATH);
        // Creates the schema, the default channel and the SuperAdmin, as a first start does.
        const { bootstrapWorker, DefaultLogger, LogLevel } = await import('@vendure/core');
        const { app } = await bootstrapWorker({
            ...config,
            logger: new DefaultLogger({ level: LogLevel.Error }),
        });
        await app.close();
        await fs.copy(DB_PATH, PRISTINE_DB_PATH);
    });

    beforeEach(async () => {
        process.chdir(PROJECT_DIR);
        await fs.copy(PRISTINE_DB_PATH, DB_PATH);
        await fs.remove(path.join(PROJECT_DIR, '.vendure'));
        delete process.env.SEED_PACK_FAIL;
    });

    afterAll(async () => {
        process.chdir(originalCwd);
        await fs.remove(DB_PATH);
        await fs.remove(PRISTINE_DB_PATH);
        await fs.remove(path.join(PROJECT_DIR, '.vendure'));
    });

    describe('seed --preset', () => {
        it('lists the presets without a preset', async () => {
            const result = await seed({});

            expect(result.envelope.status).toBe('ok');
            const names = (result.envelope.output as any).presets.map((p: any) => p.name);
            expect(names).toEqual(['eu', 'uk', 'us', 'au', 'single-country']);
        });

        it('applies a preset', async () => {
            const result = await seed({ preset: 'uk' });

            expect(result.envelope.status).toBe('ok');
            expect(result.envelope.output).toMatchObject({
                preset: { status: 'applied', name: 'uk', created: { zones: 1, taxRates: 3 } },
            });
            expect((await sentinels()).regions).toMatchObject({ state: 'complete', regions: [UK] });
        });

        it('asks for a missing required option', async () => {
            const result = await seed({ preset: 'single-country', country: 'NZ' });

            expect(result.envelope.status).toBe('incomplete');
            expect(result.envelope.needs).toEqual([
                expect.objectContaining({ kind: 'input', field: 'currency' }),
            ]);
        });

        it('rejects an unknown preset with a fix that lists the presets', async () => {
            const result = await seed({ preset: 'mars' });

            expect(result.envelope.status).toBe('error');
            expect(result.envelope.error).toMatchObject({
                code: 'core.preset-unknown',
                fixes: [{ path: ['seed'], input: {} }],
            });
        });

        it('refuses a database that is not empty', async () => {
            await seed({ preset: 'uk' });
            const result = await seed({ preset: 'us' });

            expect(result.envelope.status).toBe('error');
            expect(result.envelope.error?.code).toBe('core.preset-database-not-empty');
            expect(result.envelope.error?.message).toContain('"uk" preset');
        });

        it('rejects --first-run with a preset', async () => {
            const result = await seed({ firstRun: true, preset: 'uk' });

            expect(result.envelope.error?.code).toBe('seed.conflicting-options');
        });

        it.each([true, false])('rejects sampleData: %s without --first-run', async sampleData => {
            const result = await seed({ preset: 'uk', sampleData });

            expect(result.envelope.error?.code).toBe('seed.conflicting-options');
        });
    });

    describe('seed --first-run', () => {
        it('does nothing without a create record', async () => {
            const result = await seed({ firstRun: true });

            expect(result.envelope.status).toBe('ok');
            expect(result.envelope.output).toMatchObject({
                preset: { status: 'skipped' },
                structure: { status: 'skipped' },
                scenario: { status: 'skipped' },
            });
        });

        it('applies the recorded preset once, then returns at once', async () => {
            await writeRecord({
                regions: [{ preset: 'single-country', options: { country: 'NZ', currency: 'NZD' } }],
            });

            const first = await seed({ firstRun: true });
            expect(first.envelope.status).toBe('ok');
            expect(first.envelope.output).toMatchObject({
                preset: { status: 'applied', name: 'single-country' },
                scenario: { status: 'skipped' },
            });

            // A config whose bootstrap fails proves that the second run does not start Vendure.
            const second = seedInProcess(['--first-run', '--config', BROKEN_CONFIG]);
            expect(second.exitCode).toBe(0);
            expect(second.envelope.status).toBe('ok');
            expect(second.envelope.output).toMatchObject({
                preset: { status: 'already-applied', name: 'single-country' },
            });
            const zones = await query('SELECT name FROM zone');
            expect(zones).toEqual([{ name: 'NZ' }]);
        });

        it('seeds the regions, the structure and the sample data, each once', async () => {
            await writeRecord({ regions: [UK], structure: SHOP, sampleData: DEMO });

            const first = await seed({ firstRun: true });
            expect(first.envelope.status).toBe('ok');
            expect(first.envelope.output).toMatchObject({
                preset: { status: 'applied', name: 'uk', created: { zones: 1 } },
                structure: { status: 'applied', name: 'shop' },
                scenario: { status: 'applied', name: 'demo' },
            });
            expect(await query("SELECT id FROM stock_location WHERE name = 'Berlin'")).toHaveLength(1);
            expect(await sentinels()).toEqual({
                regions: expect.objectContaining({ state: 'complete', regions: [UK] }),
                structure: expect.objectContaining({ state: 'complete', ...SHOP }),
                sampleData: expect.objectContaining({ state: 'complete', ...DEMO }),
            });

            const again = await seed({ firstRun: true });
            expect(again.envelope.output).toEqual({
                preset: { status: 'already-applied', name: 'uk' },
                structure: { status: 'already-applied', name: 'shop' },
                scenario: { status: 'already-applied', name: 'demo' },
            });
        });

        it('rolls back a part that fails, and seeds only that part on the next run', async () => {
            await writeRecord({ regions: [UK], sampleData: DEMO });

            process.env.SEED_PACK_FAIL = 'seed';
            const failedRun = await seed({ firstRun: true });
            expect(failedRun.envelope.status).toBe('failed');
            expect(failedRun.envelope.output).toMatchObject({
                preset: { status: 'applied', name: 'uk' },
                scenario: { status: 'failed', name: 'demo', error: { code: 'seed.failed' } },
            });
            expect(await query('SELECT id FROM product')).toEqual([]);

            delete process.env.SEED_PACK_FAIL;
            const retry = await seed({ firstRun: true });
            expect(retry.envelope.output).toMatchObject({
                preset: { status: 'already-applied', name: 'uk' },
                scenario: { status: 'applied', name: 'demo' },
            });
            expect(await query('SELECT id FROM product')).toHaveLength(1);
        });

        it('repeats the work after the commit until it is done', async () => {
            await writeRecord({ regions: [UK], sampleData: DEMO });

            process.env.SEED_PACK_FAIL = 'afterCommit';
            for (let run = 0; run < 2; run++) {
                const failedRun = await seed({ firstRun: true });
                expect(failedRun.envelope.output).toMatchObject({
                    scenario: {
                        status: 'failed',
                        name: 'demo',
                        reason: expect.stringContaining('The images failed'),
                        error: { code: 'core.seed-after-commit-failed' },
                    },
                });
                expect((await sentinels()).sampleData.state).toBe('committed');
            }

            delete process.env.SEED_PACK_FAIL;
            const retry = await seed({ firstRun: true });
            expect(retry.envelope.status).toBe('ok');
            expect(retry.envelope.output).toMatchObject({ scenario: { status: 'applied', name: 'demo' } });
            expect(await query('SELECT id FROM product')).toHaveLength(1);
            expect(await query("SELECT id FROM zone WHERE name = 'Images'")).toHaveLength(1);
            expect((await sentinels()).sampleData.state).toBe('complete');
        });

        it('seeds a Market for each region, after the structure that creates one of them', async () => {
            const eu = { preset: 'eu', options: { country: 'DE' }, countries: ['DE', 'FR'] };
            const uk = { ...UK, marketCode: 'uk' };
            const structure = { ...SHOP, answers: { locations: ['Berlin'], market: 'uk' } };
            await writeRecord({ regions: [eu, uk], structure });

            const first = await seed({ firstRun: true });
            expect(first.envelope.status).toBe('ok');
            expect(first.envelope.output).toMatchObject({
                structure: { status: 'applied', name: 'shop' },
                preset: { status: 'applied', name: 'eu, uk', created: { zones: 2 } },
            });
            expect(await query('SELECT code, currencyCode FROM market ORDER BY id')).toEqual([
                { code: 'default-store', currencyCode: 'EUR' },
                { code: 'uk', currencyCode: 'GBP' },
            ]);
            expect((await sentinels()).regions).toMatchObject({ regions: [eu, uk] });

            const second = await seed({ firstRun: true });
            expect(second.envelope.output).toMatchObject({
                preset: { status: 'already-applied', name: 'eu, uk' },
            });
        });

        it('retries only the regions when they fail after the structure', async () => {
            const uk = { ...UK, marketCode: 'uk' };
            await writeRecord({ regions: [uk], structure: SHOP, sampleData: DEMO });

            const failedRun = await seed({ firstRun: true });
            expect(failedRun.envelope.status).toBe('failed');
            expect(failedRun.envelope.output).toMatchObject({
                structure: { status: 'applied' },
                preset: {
                    status: 'failed',
                    reason: expect.stringContaining('default Market'),
                    error: { code: 'core.seed-regions-invalid' },
                },
                scenario: { status: 'skipped', reason: expect.stringContaining('also records regions') },
            });

            await writeRecord({ regions: [UK, { ...uk, preset: 'us' }], structure: SHOP, sampleData: DEMO });
            const retry = await seed({ firstRun: true });
            expect(retry.envelope.output).toMatchObject({
                structure: { status: 'already-applied' },
                preset: { status: 'applied', name: 'uk, us' },
                scenario: { status: 'applied' },
            });
            expect(await query("SELECT id FROM stock_location WHERE name = 'Berlin'")).toHaveLength(1);
        });

        it('leaves the sample data out in production, on every run, until it is asked for', async () => {
            await writeRecord({ regions: [UK], structure: SHOP, sampleData: DEMO });
            const nodeEnv = process.env.NODE_ENV;
            process.env.NODE_ENV = 'production';
            try {
                for (const status of ['applied', 'already-applied']) {
                    const run = await seed({ firstRun: true });
                    expect(run.envelope.status).toBe('ok');
                    expect(run.envelope.output).toMatchObject({
                        structure: { status },
                        preset: { status },
                        scenario: {
                            status: 'skipped',
                            name: 'demo',
                            reason: expect.stringContaining('NODE_ENV is production'),
                        },
                    });
                    expect(await query('SELECT id FROM product')).toEqual([]);
                }
                // The second run has nothing to do, so it does not start Vendure.
                const idle = seedInProcess(['--first-run', '--config', BROKEN_CONFIG]);
                expect(idle.exitCode).toBe(0);
                expect(idle.envelope.output).toMatchObject({ scenario: { status: 'skipped' } });

                // Data that was asked for once is finished, and then reported, without the option.
                process.env.SEED_PACK_FAIL = 'afterCommit';
                const asked = await seed({ firstRun: true, sampleData: true });
                expect(asked.envelope.output).toMatchObject({ scenario: { status: 'failed' } });
                expect(await query('SELECT id FROM product')).toHaveLength(1);
                delete process.env.SEED_PACK_FAIL;
                for (const status of ['applied', 'already-applied']) {
                    const run = await seed({ firstRun: true });
                    expect(run.envelope.output).toMatchObject({ scenario: { status } });
                }
                expect(await query('SELECT id FROM product')).toHaveLength(1);
            } finally {
                process.env.NODE_ENV = nodeEnv;
            }
        });

        it('seeds the shop without its sample data, which a later run adds', async () => {
            await writeRecord({ regions: [UK], structure: SHOP, sampleData: DEMO });

            const deployed = await seed({ firstRun: true, sampleData: false });
            expect(deployed.envelope.status).toBe('ok');
            expect(deployed.envelope.output).toMatchObject({
                preset: { status: 'applied' },
                structure: { status: 'applied' },
                scenario: { status: 'skipped', reason: '--no-sample-data was given' },
            });
            expect(await query('SELECT id FROM product')).toEqual([]);
            expect(Object.keys(await sentinels()).sort()).toEqual(['regions', 'structure']);

            const later = await seed({ firstRun: true });
            expect(later.envelope.output).toMatchObject({
                structure: { status: 'already-applied' },
                scenario: { status: 'applied', name: 'demo' },
            });
            expect(await query('SELECT id FROM product')).toHaveLength(1);
        });

        it('seeds sample data that was added to create.json later', async () => {
            await writeRecord({ regions: [UK] });
            await seed({ firstRun: true });
            await writeRecord({ regions: [UK], sampleData: DEMO });

            const result = await seed({ firstRun: true });

            expect(result.envelope.output).toMatchObject({
                preset: { status: 'already-applied' },
                scenario: { status: 'applied', name: 'demo' },
            });
        });

        it('does not add sample data to a shop that has a customer', async () => {
            await writeRecord({ regions: [UK] });
            await seed({ firstRun: true });
            const [pool] = await query('SELECT id FROM customer_pool');
            await execute(
                "INSERT INTO customer (firstName, lastName, emailAddress, poolId) VALUES ('A', 'B', 'a@b.c', ?)",
                pool.id,
            );
            await writeRecord({ regions: [UK], sampleData: DEMO });

            const result = await seed({ firstRun: true });

            expect(result.envelope.status).toBe('ok');
            expect(result.envelope.output).toMatchObject({
                scenario: {
                    status: 'skipped',
                    reason: expect.stringContaining('products, orders or customers'),
                },
            });
        });

        it('seeds nothing into a database that was restored from a copy', async () => {
            for (const { key, value } of restoredSeedSentinels('nightly')) {
                await execute(
                    "INSERT INTO settings_store_entry (key, value, scope) VALUES (?, ?, '')",
                    key,
                    JSON.stringify(value),
                );
            }
            await writeRecord({ regions: [UK], structure: SHOP, sampleData: DEMO });

            const result = await seed({ firstRun: true });

            const skipped = { status: 'skipped', reason: expect.stringContaining('restored from "nightly"') };
            expect(result.envelope.output).toMatchObject({
                preset: skipped,
                structure: skipped,
                scenario: skipped,
            });
            expect(await query('SELECT id FROM zone')).toEqual([]);
        });

        it('reports an answer that the pack refuses, and seeds nothing after it', async () => {
            await writeRecord({ regions: [UK], structure: { ...SHOP, answers: {} }, sampleData: DEMO });

            const result = await seed({ firstRun: true });

            expect(result.envelope.status).toBe('failed');
            expect(result.envelope.output).toMatchObject({
                structure: { status: 'failed', error: { code: 'core.seed-answer-invalid' } },
                preset: { status: 'skipped', reason: expect.stringContaining('also records structure') },
                scenario: { status: 'skipped' },
            });
        });

        it('seeds a pack of the CLI itself', async () => {
            const load = vi.fn(() => ({ name: 'built-in', seed: () => Promise.resolve() }));
            CLI_SEED_PACKS.push({ name: 'built-in', load });
            try {
                const source = { type: 'cli', version: '4.0.0' };
                await writeRecord({ structure: { name: 'built-in', source, answers: {} } });

                const result = await seed({ firstRun: true });

                expect(result.envelope.output).toMatchObject({
                    preset: { status: 'skipped' },
                    structure: { status: 'applied', name: 'built-in' },
                });
                expect(load).toHaveBeenCalledTimes(1);
                expect((await sentinels()).structure).toMatchObject({ source });
            } finally {
                CLI_SEED_PACKS.pop();
            }
        });

        it('names the missing tables of a plugin, and seeds nothing', async () => {
            await writeRecord({ regions: [UK] });

            const result = seedInProcess(['--first-run', '--config', NEW_PLUGIN_CONFIG]);

            expect(result.exitCode).toBe(1);
            expect(result.envelope.error).toMatchObject({
                code: 'seed.tables-missing',
                message: expect.stringContaining('new_plugin_review'),
                fixes: [
                    expect.objectContaining({ path: ['migrate', 'generate'] }),
                    expect.objectContaining({ path: ['migrate', 'run'] }),
                ],
            });
            expect(await query('SELECT id FROM zone')).toEqual([]);
        });

        it('seeds with `synchronize`, which creates the tables of a new plugin', async () => {
            await writeRecord({ regions: [UK] });
            process.env.SEED_SYNCHRONIZE = 'true';
            try {
                const result = seedInProcess(['--first-run', '--config', NEW_PLUGIN_CONFIG]);

                expect(result.envelope.output).toMatchObject({ preset: { status: 'applied', name: 'uk' } });
                expect(await query('SELECT id FROM new_plugin_review')).toEqual([]);
            } finally {
                delete process.env.SEED_SYNCHRONIZE;
            }

            // Now the tables are checked, which must not change the config that Vendure starts with.
            await writeRecord({ regions: [UK], sampleData: DEMO });
            const checked = seedInProcess(['--first-run', '--config', NEW_PLUGIN_CONFIG]);
            expect(checked.envelope.output).toMatchObject({ scenario: { status: 'applied' } });
        });

        it('reads a record of version 1', async () => {
            await fs.outputJson(RECORD_PATH, {
                version: 1,
                createdWith: '4.0.0',
                packageManager: 'npm',
                preset: { name: 'uk', options: {} },
                scenario: { name: 'demo', package: './seed-pack', version: '1.0.0' },
                features: [],
                storefront: null,
                agents: [],
            });

            const result = await seed({ firstRun: true });

            expect(result.envelope.output).toMatchObject({
                preset: { status: 'applied', name: 'uk' },
                structure: { status: 'skipped' },
                scenario: { status: 'applied', name: 'demo' },
            });
        });

        it('skips a database that is not empty and has no sentinel, and writes nothing', async () => {
            await execute(
                "INSERT INTO zone (name, createdAt, updatedAt) VALUES ('Hand-made', datetime('now'), datetime('now'))",
            );
            await writeRecord({ regions: [UK] });

            const result = await seed({ firstRun: true });

            expect(result.envelope.status).toBe('ok');
            expect(result.envelope.output).toMatchObject({ preset: { status: 'skipped', name: 'uk' } });
            expect(await query('SELECT name FROM zone')).toEqual([{ name: 'Hand-made' }]);
            expect(
                await query("SELECT key FROM settings_store_entry WHERE key LIKE 'vendure.seed.%'"),
            ).toEqual([]);
        });

        it('fails the pending steps when Vendure cannot start', async () => {
            await writeRecord({ regions: [UK], sampleData: DEMO });

            const result = seedInProcess(['--first-run', '--config', BROKEN_CONFIG]);

            expect(result.exitCode).toBe(1);
            expect(result.envelope.status).toBe('failed');
            expect(result.envelope.output).toMatchObject({
                preset: {
                    status: 'failed',
                    name: 'uk',
                    error: { code: 'seed.failed', message: expect.stringContaining('broken plugin') },
                },
                scenario: { status: 'skipped' },
            });
            expect(await query('SELECT name FROM zone')).toEqual([]);
        });

        it('ignores a record with a newer version, with a notice', async () => {
            await fs.outputJson(RECORD_PATH, { version: 3 });

            const result = await seed({ firstRun: true });

            expect(result.envelope.status).toBe('ok');
            expect(result.envelope.notices).toEqual([
                expect.objectContaining({ level: 'warning', message: expect.stringContaining('version 3') }),
            ]);
        });

        it('rejects an invalid record', async () => {
            await fs.outputJson(RECORD_PATH, { version: 1, preset: 'uk' });

            const result = await seed({ firstRun: true });

            expect(result.envelope.error?.code).toBe('seed.create-record-invalid');
        });
    });
});
