import {
    CommandContext,
    CommandErrorDefinition,
    CommandRunResult,
    ErrorResult,
    fail,
    failed,
    incomplete,
    IncompleteResult,
    isErrorResult,
} from '@vendure/common/lib/command';
import {
    CREATE_RECORD_PATH,
    CreateRecord,
    parseCreateRecord,
    SeedPackReference,
} from '@vendure/common/lib/create-record';
import { SEED_PART_LABELS, SEED_PARTS, SeedPackPart, SeedPart } from '@vendure/common/lib/seed-sentinel';
import type { SeedPack, SeedPackResult, VendureConfig } from '@vendure/core';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
    configErrorResult,
    loadProjectConfigWith,
    loadSourceConfig,
} from '../../shared/load-project-config.js';
import { loadVendureConfigFromPath } from '../../shared/load-vendure-config-file.js';
import { requireProjectCore, withCoreRunningInCli } from '../../shared/project-core.js';
import { INSIDE_VENDURE_PROJECT, projectRootDir, resolveProjectRoot } from '../../shared/project-root.js';

import { CLI_SEED_PACKS } from './cli-seed-packs.js';
import { EarlierSteps, PartPlan, planPart } from './seed-plan.js';
import { readSeedState, SeedState } from './seed-state.js';
import {
    seedConfigUnreadable,
    seedConflictingOptions,
    seedCoreUnsupported,
    seedCreateRecordInvalid,
    seedDatabaseUnreadable,
    seedErrorsByCode,
    seedFailed,
    seedTablesMissing,
} from './seed.errors.js';
import { SeedInput, SeedOutput, SeedStep } from './seed.schema.js';

type ProjectCore = ReturnType<typeof requireProjectCore>;
type App = Awaited<ReturnType<ProjectCore['bootstrapWorker']>>['app'];

export async function run(input: SeedInput, ctx: CommandContext): Promise<CommandRunResult<SeedOutput>> {
    if (input.firstRun) {
        if (input.preset || input.country || input.currency) {
            return fail(seedConflictingOptions, {
                message:
                    '--first-run applies what .vendure/create.json records, so it takes no --preset, --country or --currency.',
            });
        }
        return runFirstRun(input, ctx);
    }
    if (input.sampleData !== undefined) {
        return fail(seedConflictingOptions, {
            message:
                '--sample-data and --no-sample-data work only with --first-run. A preset has no sample data.',
        });
    }
    const core = requireProjectCore(ctx.cwd);
    const unsupported = checkCoreSupportsSeeding(core);
    if (unsupported) {
        return unsupported;
    }
    if (!input.preset) {
        return { presets: core.listPresets() };
    }
    const options = presetOptions(input);
    try {
        core.validatePresetOptions(input.preset, options);
    } catch (e) {
        return seedErrorResult(e, core);
    }
    const config = await loadSeedConfig(ctx, input.config);
    if (isErrorResult(config)) {
        return config;
    }
    const tablesMissing = await checkTables(core, config);
    if (tablesMissing) {
        return tablesMissing;
    }
    ctx.progress(`Applying the ${input.preset} preset`);
    return withApp(core, config, async app => {
        const result = await core.applyPreset(app, input.preset as string, options);
        result.notices.forEach(notice => ctx.notice('info', notice));
        return { preset: { status: 'applied', name: result.preset, created: { ...result.created } } };
    });
}

/** The key of each part in the output. `preset` and `scenario` are the names other tools read. */
const OUTPUT_KEYS = {
    regions: 'preset',
    structure: 'structure',
    sampleData: 'scenario',
} as const satisfies Record<SeedPart, keyof SeedOutput>;

/**
 * Seeds the parts that `.vendure/create.json` records, each once per database. {@link planPart} says
 * what happens to each part. The seed sentinels are read over a plain database connection first, so
 * a database that is already seeded returns without bootstrapping Vendure.
 */
async function runFirstRun(input: SeedInput, ctx: CommandContext): Promise<CommandRunResult<SeedOutput>> {
    const projectRoot = projectRootDir(resolveProjectRoot(ctx.cwd, INSIDE_VENDURE_PROJECT)) ?? ctx.cwd;
    const record = await readCreateRecord(projectRoot, ctx);
    if (isErrorResult(record)) {
        return record;
    }
    const seed = record?.seed;
    if (!seed || !(seed.regions.length || seed.structure || seed.sampleData)) {
        const reason = record ? 'create.json records nothing to seed' : `there is no ${CREATE_RECORD_PATH}`;
        const skipped: SeedStep = { status: 'skipped', reason };
        return toOutput({ regions: skipped, structure: skipped, sampleData: skipped });
    }
    const config = await loadSeedConfig(ctx, input.config);
    if (isErrorResult(config)) {
        return config;
    }
    let state: SeedState;
    try {
        state = await readSeedState(config, ctx.cwd);
    } catch (e) {
        return fail(seedDatabaseUnreadable, { message: errorMessage(e) });
    }

    const plan = (part: SeedPart, earlier: EarlierSteps): PartPlan => {
        const planned = planPart(part, seed, state, earlier);
        return part === 'sampleData' ? leaveOutSampleData(planned, input.sampleData) : planned;
    };

    // The parts before the first one with work are decided without starting Vendure.
    const steps: EarlierSteps = {};
    const firstPending = SEED_PARTS.find(part => {
        const planned = plan(part, steps);
        if (planned.action === 'done') {
            steps[part] = planned.step;
        }
        return planned.action !== 'done';
    });
    if (!firstPending) {
        return toOutput(steps);
    }

    const core = requireProjectCore(ctx.cwd);
    const unsupported = checkCoreSupportsSeeding(core) ?? (await checkTables(core, config));
    if (unsupported) {
        return unsupported;
    }
    const remaining = SEED_PARTS.slice(SEED_PARTS.indexOf(firstPending));
    const outcome = await withApp(core, config, async app => {
        for (const part of remaining) {
            const planned = plan(part, steps);
            steps[part] =
                planned.action === 'done'
                    ? planned.step
                    : await runPart({ part, planned, record, core, app, projectRoot, ctx });
        }
        return {};
    });
    if (isErrorResult(outcome)) {
        failRemaining(outcome, remaining, steps, plan);
    }
    const output = toOutput(steps);
    return Object.values(steps).some(step => step.status === 'failed') ? failed(output) : output;
}

/**
 * Skips the sample data with `--no-sample-data`, and in production unless `--sample-data` asks for it.
 * Data that is already committed was asked for, so in production its unfinished work is finished.
 */
function leaveOutSampleData(planned: PartPlan, sampleData: boolean | undefined): PartPlan {
    if (planned.action === 'done' || sampleData) {
        return planned;
    }
    const skip = (reason: string): PartPlan => ({
        action: 'done',
        step: { status: 'skipped', name: planned.name, reason },
    });
    if (sampleData === false) {
        return skip('--no-sample-data was given');
    }
    return planned.action === 'seed' && process.env.NODE_ENV === 'production'
        ? skip('NODE_ENV is production. Pass --sample-data to seed it anyway')
        : planned;
}

/**
 * Vendure did not start, or failed outside a seed, so every part that was still to run failed.
 * `runPart` catches every seed error, so the outcome is never incomplete here.
 */
function failRemaining(
    { code, details }: ErrorResult,
    remaining: SeedPart[],
    steps: EarlierSteps,
    plan: (part: SeedPart, earlier: EarlierSteps) => PartPlan,
): void {
    const message =
        (details as { message?: string } | undefined)?.message ??
        'Vendure could not be started to seed the database';
    for (const part of remaining.filter(p => !steps[p])) {
        const planned = plan(part, steps);
        steps[part] =
            planned.action === 'done'
                ? planned.step
                : { status: 'failed', name: planned.name, reason: message, error: { code, message } };
    }
}

function toOutput(steps: EarlierSteps): SeedOutput {
    return Object.fromEntries(SEED_PARTS.map(part => [OUTPUT_KEYS[part], steps[part]]));
}

const DEFAULT_CONFIG_FILES = ['src/vendure-config.ts', 'vendure-config.ts'];

interface RunPartOptions {
    part: SeedPart;
    planned: Exclude<PartPlan, { action: 'done' }>;
    record: CreateRecord;
    core: ProjectCore;
    app: App;
    projectRoot: string;
    ctx: CommandContext;
}

async function runPart(options: RunPartOptions): Promise<SeedStep> {
    const { part, planned, record, core, app, projectRoot, ctx } = options;
    const { name } = planned;
    ctx.progress(
        planned.action === 'finish'
            ? `Finishing the ${SEED_PART_LABELS[part]}: ${name}`
            : `Seeding the ${SEED_PART_LABELS[part]}: ${name}`,
    );
    if (planned.action === 'finish' && planned.otherAnswers) {
        ctx.notice(
            'info',
            `"${name}" was seeded with other answers than ${CREATE_RECORD_PATH} has now. It is finished with the answers it was seeded with.`,
        );
    }
    try {
        if (part === 'regions') {
            const result = await core.seedRegions(app, record.seed.regions);
            result.notices.forEach(notice => ctx.notice('info', notice));
            return { status: 'applied', name, created: { ...result.created } };
        }
        const { notices } = await seedPackPart(
            core,
            app,
            part,
            record.seed[part] as SeedPackReference,
            projectRoot,
        );
        notices.forEach(notice => ctx.notice('info', notice));
        return { status: 'applied', name };
    } catch (e) {
        if (core.isSeedError(e) && e.vendureCode === 'core.seed-shop-not-empty') {
            // The database filled up since its state was read.
            return { status: 'skipped', name, reason: e.message };
        }
        return failedStep(name, e, core);
    }
}

async function seedPackPart(
    core: ProjectCore,
    app: App,
    part: SeedPackPart,
    reference: SeedPackReference,
    projectRoot: string,
): Promise<SeedPackResult> {
    let pack: SeedPack;
    if (reference.source.type === 'cli') {
        const cliPack = CLI_SEED_PACKS.find(p => p.name === reference.name);
        if (!cliPack) {
            throw new Error(
                `This version of @vendure/cli has no seed pack "${reference.name}". ${CREATE_RECORD_PATH} names it from version ${reference.source.version}`,
            );
        }
        pack = await cliPack.load(core);
    } else {
        pack = core.loadSeedPack(reference, projectRoot);
    }
    return core.seedPack(app, part, reference, pack);
}

/**
 * Checks that the database has a table for every entity, before Vendure starts. A plugin that reads
 * its table on start would otherwise fail with an error of the database driver. With `synchronize`,
 * Vendure creates the missing tables when it starts, so there is nothing to check.
 */
async function checkTables(core: ProjectCore, config: VendureConfig): Promise<ErrorResult | undefined> {
    if (config.dbConnectionOptions.synchronize) {
        return undefined;
    }
    let tables: string[];
    try {
        tables = await withCoreRunningInCli(() => core.findMissingTables(config));
    } catch {
        // A config or connection problem. Vendure reports it when it starts.
        return undefined;
    }
    return tables.length ? fail(seedTablesMissing, { tables }) : undefined;
}

function failedStep(name: string, e: unknown, core: ProjectCore): SeedStep {
    return {
        status: 'failed',
        name,
        reason: errorMessage(e),
        error: { code: core.isSeedError(e) ? e.vendureCode : seedFailed.code, message: errorMessage(e) },
    };
}

async function readCreateRecord(
    projectRoot: string,
    ctx: CommandContext,
): Promise<CreateRecord | undefined | ErrorResult> {
    let text: string;
    try {
        text = await readFile(path.join(projectRoot, CREATE_RECORD_PATH), 'utf-8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
            return undefined;
        }
        return fail(seedCreateRecordInvalid, { message: errorMessage(e) });
    }
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch (e) {
        return fail(seedCreateRecordInvalid, { message: `it is not valid JSON: ${errorMessage(e)}` });
    }
    const parsed = parseCreateRecord(json);
    if (parsed.result === 'unsupported-version') {
        ctx.notice(
            'warning',
            `${CREATE_RECORD_PATH} has version ${String(parsed.version)}, which this CLI does not know. Nothing was seeded. Update @vendure/cli.`,
        );
        return undefined;
    }
    if (parsed.result === 'invalid') {
        return fail(seedCreateRecordInvalid, { field: parsed.field, message: parsed.message });
    }
    return parsed.record;
}

/**
 * Loads the project's Vendure config. The config resolvers of the enabled packages come first.
 * Then a config at `--config`, `src/vendure-config.ts` or `vendure-config.ts` is required directly,
 * which can be seconds faster than finding it by parsing the project, and matters because a package's
 * `dev` command may run `--first-run` on every start.
 */
export async function loadSeedConfig(
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
    configFile?: string,
): Promise<VendureConfig | ErrorResult> {
    try {
        const projectRoot = projectRootDir(resolveProjectRoot(ctx.cwd, INSIDE_VENDURE_PROJECT)) ?? ctx.cwd;
        const loaded = await loadProjectConfigWith(
            { cwd: ctx.cwd, projectDir: projectRoot, configFile, signal: ctx.signal },
            async () => {
                const candidates = configFile
                    ? [path.resolve(ctx.cwd, configFile)]
                    : DEFAULT_CONFIG_FILES.map(file => path.join(projectRoot, file));
                const configPath = candidates.find(candidate => existsSync(candidate));
                const config = configPath ? await loadVendureConfigFromPath(configPath) : undefined;
                return { config: config ?? (await loadSourceConfig({ configFile, cwd: ctx.cwd })).config };
            },
        );
        return loaded.config;
    } catch (e) {
        return configErrorResult(e, ctx.signal, seedConfigUnreadable);
    }
}

/**
 * Bootstraps the project's Vendure as a worker, without its job queue, runs `fn`, and closes it.
 * Queued jobs, such as search index updates, run when the server starts.
 */
async function withApp(
    core: ProjectCore,
    config: VendureConfig,
    fn: (app: App) => Promise<SeedOutput>,
): Promise<CommandRunResult<SeedOutput>> {
    let app: App | undefined;
    try {
        return await withCoreRunningInCli(async () => {
            // Only errors are logged, so the seed's own output is not buried in bootstrap logs.
            const logger = new core.DefaultLogger({ level: core.LogLevel.Error });
            app = (await core.bootstrapWorker({ ...config, logger })).app;
            return await fn(app);
        });
    } catch (e) {
        return seedErrorResult(e, core);
    } finally {
        await app?.close();
    }
}

function seedErrorResult(e: unknown, core: ProjectCore): ErrorResult | IncompleteResult {
    if (core.isSeedError(e)) {
        if (e.vendureCode === 'core.preset-invalid-option' && e.details.reason === 'is required') {
            return incomplete([
                {
                    kind: 'input',
                    field: e.details.option,
                    description: describeOption(core, e.details.preset, e.details.option),
                },
            ]);
        }
        // The project's core can be newer than this CLI, and throw a code the CLI does not know.
        const definition: CommandErrorDefinition | undefined =
            seedErrorsByCode[e.vendureCode as keyof typeof seedErrorsByCode];
        return definition
            ? fail(definition, { ...e.details, message: e.message })
            : fail(seedFailed, { message: e.message });
    }
    return fail(seedFailed, { message: errorMessage(e) });
}

function describeOption(core: ProjectCore, preset: string, option: string): string {
    return (
        core.getPreset(preset)?.options?.[option]?.description ??
        `The ${option} option of the ${preset} preset`
    );
}

function presetOptions(input: SeedInput): Record<string, string> {
    const options: Record<string, string> = {};
    if (input.country) {
        options.country = input.country;
    }
    if (input.currency) {
        options.currency = input.currency;
    }
    return options;
}

/**
 * The CLI loads the project's `@vendure/core`, which has the presets API from version 4.
 */
function checkCoreSupportsSeeding(core: ProjectCore): ErrorResult | undefined {
    const api = core as Partial<ProjectCore>;
    if (
        typeof api.applyPreset !== 'function' ||
        typeof api.seedRegions !== 'function' ||
        typeof api.seedPack !== 'function' ||
        typeof api.findMissingTables !== 'function' ||
        typeof api.isSeedError !== 'function'
    ) {
        return fail(seedCoreUnsupported, { version: core.VENDURE_VERSION ?? 'unknown' });
    }
    return undefined;
}

function errorMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}
