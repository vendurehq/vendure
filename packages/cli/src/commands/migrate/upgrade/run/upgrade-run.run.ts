import {
    CommandContext,
    CommandFix,
    ErrorResult,
    fail,
    failed,
    FailedResult,
    incomplete,
    IncompleteResult,
    isErrorResult,
} from '@vendure/common/lib/command';
import type { VendureLogger } from '@vendure/core';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { withCoreRunningInCli } from '../../../../shared/project-core.js';
import {
    checkBeforeGenerate,
    generateRefusal,
    upgradeDecisions,
    upgradeOutputDir,
    upgradeRolling,
    writeUpgradeMigrations,
} from '../generate/generate-upgrade.js';
import { upgradeDatabaseEmpty, upgradeFilesMissing } from '../generate/upgrade-generate.errors.js';
import { detectUpgradeState, isBeforeSchema, UpgradeState } from '../phase.js';
import { Finding, PREFLIGHT_CODES, runPreflight } from '../preflight.js';
import { configOfTarget, loadV4ProjectCore, V4ProjectCore } from '../upgrade-core.js';
import {
    BEFORE_SCHEMA_PART,
    findUpgradeFiles,
    isClassOfFile,
    isDataPart,
    isUpgradeMigrationClass,
    markedStatements,
    SCHEMA_PART,
    UpgradeFile,
    upStatements,
} from '../upgrade-files.js';
import type { UpgradeInput } from '../upgrade-input.js';
import { hasBeforeSchemaSteps, openUpgradeTarget, UpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';

import { runFailed, runIdColumnRecreated, runMigrationsNotLoaded } from './upgrade-run.errors.js';
import { REGENERATE_CONSENT } from './upgrade-run.plan.js';
import type { UpgradeRunInput, UpgradeRunOutput } from './upgrade-run.schema.js';

const VERIFY_NEXT: CommandFix = {
    description: 'Check the upgraded database, which only reads it',
    path: ['migrate', 'upgrade', 'verify'],
    input: {},
};

const FINISH_NEXT: CommandFix = {
    description: 'Once every v3 server has stopped, remove the v3 tables',
    path: ['migrate', 'upgrade', 'finish'],
    input: {},
};

/** The target of a phase that loaded the config of the project. */
type ProjectTarget = UpgradeTarget & { project: NonNullable<UpgradeTarget['project']> };

/** What the read-only connection showed before the run. */
interface TargetState {
    target: ProjectTarget;
    state: UpgradeState;
    executed: string[];
    outputDir: string;
    pending: UpgradeFile[];
    findings: Finding[];
}

/** What a caller that drives the run itself, such as `rehearse`, can watch and control. */
export interface RunUpgradeHooks {
    /** Called when a migration starts and when it is done. */
    onMigration?: (event: { migration: string; state: 'started' | 'done' }) => void;
    /**
     * Stops the run before the first migration this returns true for starts. The migrations that
     * ran before it stay recorded, and running again continues with that one.
     */
    pauseBefore?: (migration: string) => boolean;
}

/** The result of a run that a hook paused: the output, and the migration it stopped before. */
export type RunUpgradeOutput = UpgradeRunOutput & { pausedBefore?: string };

/** What {@link runUpgrade} returns. */
export type RunUpgradeResult =
    | RunUpgradeOutput
    | ErrorResult
    | IncompleteResult
    | FailedResult<RunUpgradeOutput>;

/**
 * Takes a v3 database to v4: it writes the upgrade migrations when the folder has none that have
 * not run, as `generate` does, and then runs the migrations that have not run, reporting each one.
 * The host has already checked the `backup` and `runUpgrade` consents.
 *
 * After a failure, running it again continues the upgrade: the migrations that ran are recorded,
 * and the failed one rolled back, on Postgres and SQLite, or continues where it stopped, for the
 * data migrations. On MySQL and MariaDB each schema statement commits on its own, so a schema
 * migration which stopped part way is generated again from the database, after consent, and the
 * file of the earlier run is kept as `<file>.orig`.
 */
export function run(input: UpgradeRunInput, ctx: CommandContext) {
    return runUpgrade(input, ctx);
}

/** {@link run}, which a caller that drives the run itself can pause and watch with `hooks`. */
export async function runUpgrade(
    input: UpgradeRunInput,
    ctx: CommandContext,
    hooks: RunUpgradeHooks = {},
): Promise<RunUpgradeResult> {
    const read = await readTarget(input, ctx);
    if (isErrorResult(read)) {
        return read;
    }
    const { target, state, executed, outputDir, findings } = read;
    let { pending } = read;
    const output = (overrides: Partial<RunUpgradeOutput> = {}): RunUpgradeOutput => ({
        database: target.database,
        nothingToDo: false,
        generated: [],
        regenerated: null,
        migrationsRan: [],
        log: [],
        phase: state.phase,
        steps: state.steps,
        findings,
        next: nextSteps(state),
        ...overrides,
    });
    if (state.phase === 'empty') {
        return fail(upgradeDatabaseEmpty, {});
    }
    if (!pending.length) {
        if (state.phase === 'migrated' || state.phase === 'finish-pending') {
            return output({ nothingToDo: true });
        }
        if (state.phase === 'in-progress') {
            return fail(upgradeFilesMissing, { outputDir });
        }
    }
    const refusal = generateRefusal(findings);
    if (refusal) {
        return 'blocked' in refusal ? failed(output()) : incomplete(refusal.needs, output());
    }
    const core = loadV4ProjectCore('run', target, ctx.cwd);
    if (isErrorResult(core)) {
        return core;
    }
    let generated: string[] = [];
    if (!pending.length) {
        ctx.progress('Writing the upgrade migrations');
        const written = await writeUpgradeMigrations(core, target, input, { outputDir, executed });
        if (isErrorResult(written)) {
            return written;
        }
        pending = written;
        generated = written.map(file => file.file);
    }
    const regenerated = await resumeSchemaMigration(core, target, input, pending[0], ctx);
    if (isErrorResult(regenerated) || (regenerated && 'vendureResult' in regenerated)) {
        return regenerated;
    }
    // A statement the generator could not leave out would delete the data of an id column
    const marked = pending.flatMap(file => markedStatements(file.file));
    if (marked.length) {
        return fail(runIdColumnRecreated, { statements: marked });
    }
    const ran = await runUpgradeMigrations(core, target, pending, ctx, hooks);
    if (isErrorResult(ran)) {
        return ran;
    }
    const notLoaded = pending.filter(file => !ran.migrationsRan.some(name => isClassOfFile(name, file)));
    if (!ran.pausedBefore && notLoaded.length) {
        return fail(runMigrationsNotLoaded, { files: notLoaded.map(file => file.file) });
    }
    const after = await readState(input, ctx);
    if (isErrorResult(after)) {
        return after;
    }
    if (after.phase === 'prepared' && !ran.pausedBefore) {
        // The 0-prepare migration of the plugins ran, so the schema of the upgrade can be generated
        // now: the rest of the upgrade is generated and run as a run of its own
        return continueAfterBeforeSchemaSteps(
            await runUpgrade(input, ctx, hooks),
            output({ generated, migrationsRan: ran.migrationsRan, log: ran.log }),
        );
    }
    return output({
        generated,
        regenerated,
        migrationsRan: ran.migrationsRan,
        log: ran.log,
        phase: after.phase,
        steps: after.steps,
        next: nextSteps(after),
        ...(ran.pausedBefore ? { pausedBefore: ran.pausedBefore } : {}),
    });
}

/**
 * The result of the run that continued the upgrade after the `0-prepare` migration, with what the
 * run of the `0-prepare` migration did before it.
 */
function continueAfterBeforeSchemaSteps(
    result: RunUpgradeResult,
    before: RunUpgradeOutput,
): RunUpgradeResult {
    if (isErrorResult(result)) {
        return result;
    }
    const merge = (output: RunUpgradeOutput): RunUpgradeOutput => ({
        ...output,
        nothingToDo: false,
        generated: [...before.generated, ...output.generated],
        migrationsRan: [...before.migrationsRan, ...output.migrationsRan],
        log: [...before.log, ...output.log],
    });
    if ('vendureResult' in result) {
        const partial = result.output as RunUpgradeOutput | null | undefined;
        return partial ? { ...result, output: merge(partial) } : result;
    }
    return merge(result);
}

/**
 * Reads the phase, the upgrade migrations of the folder that have not run and the preflight, and
 * on a v3 database without them, the checks that `generate` runs before it writes them.
 */
async function readTarget(input: UpgradeRunInput, ctx: CommandContext): Promise<TargetState | ErrorResult> {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    try {
        const { project } = target;
        if (!project) {
            throw new Error('run loads the config of the project');
        }
        ctx.progress('Reading the database');
        const { reader } = target.connection;
        const state = await detectUpgradeState(reader, { beforeSchemaSteps: hasBeforeSchemaSteps(target) });
        const executed = await reader.executedMigrations();
        const outputDir = upgradeOutputDir(input, ctx.cwd, project);
        const files = findUpgradeFiles(outputDir, executed);
        const pending = files.filter(file => !file.applied);
        const rolling = upgradeRolling(target, input, files, outputDir);
        if (isErrorResult(rolling)) {
            return rolling;
        }
        let findings: Finding[];
        if (isBeforeSchema(state.phase) && !pending.length) {
            const checked = await checkBeforeGenerate(target, ctx);
            if (isErrorResult(checked)) {
                return checked;
            }
            findings = checked;
        } else {
            findings = (
                await runPreflight({
                    db: reader,
                    phase: state.phase,
                    database: target.database,
                    decisions: target.decisions,
                    config: target.config,
                    coreVersion: target.coreVersion,
                })
            ).findings;
        }
        return {
            target: { ...target, project },
            state,
            executed,
            outputDir,
            pending,
            // The run asks for its own consent
            findings: findings.filter(f => f.code !== PREFLIGHT_CODES.backupConsent),
        };
    } catch (e) {
        return fail(databaseUnreadable, { message: e instanceof Error ? e.message : String(e) });
    } finally {
        // Closed before the migrations run: on SQLite, an open read would block their writes
        await target.connection.close();
    }
}

/** The phase of the database after the run. */
async function readState(input: UpgradeInput, ctx: CommandContext): Promise<UpgradeState | ErrorResult> {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    try {
        return await detectUpgradeState(target.connection.reader, {
            beforeSchemaSteps: hasBeforeSchemaSteps(target),
        });
    } catch (e) {
        return fail(databaseUnreadable, { message: e instanceof Error ? e.message : String(e) });
    } finally {
        await target.connection.close();
    }
}

function nextSteps(state: UpgradeState): CommandFix[] {
    if (state.phase === 'finish-pending') {
        return [VERIFY_NEXT, FINISH_NEXT];
    }
    return state.phase === 'migrated' ? [VERIFY_NEXT] : [];
}

/**
 * On MySQL and MariaDB, when the first migration to run is the schema migration of the upgrade,
 * an earlier run of it may have stopped part way, with some of its statements applied. It is
 * generated again from the database: when that leaves out statements of the file, they have run,
 * and the file is replaced after consent. Postgres and SQLite rolled the failed migration back, so
 * it runs again as it is.
 */
export async function resumeSchemaMigration(
    core: V4ProjectCore,
    target: ProjectTarget,
    input: UpgradeRunInput,
    first: UpgradeFile | undefined,
    ctx: CommandContext,
): Promise<UpgradeRunOutput['regenerated'] | ErrorResult | ReturnType<typeof incomplete>> {
    if (!first || first.part !== SCHEMA_PART || !['mysql', 'mariadb'].includes(target.database.type)) {
        return null;
    }
    const content = fs.readFileSync(first.file, 'utf-8');
    const original = upStatements(content);
    let regenerated: { content: string; statements: string[] };
    try {
        ctx.progress(`Checking which statements of ${path.basename(first.file)} have run`);
        regenerated = await withCoreRunningInCli(() =>
            core.generateV4UpgradeSchemaMigration(configOfTarget(target.project), {
                file: first.file,
                v4Upgrade: upgradeDecisions(target, input),
                v4UpgradeEntities: target.decisions.packageEntities,
            }),
        );
    } catch (e) {
        return fail(runFailed, {
            migration: path.basename(first.file),
            message: e instanceof Error ? e.message : String(e),
            resume: 'The schema migration could not be generated again from the database. Restore the backup.',
        });
    }
    const statements = regenerated.statements.map(statement => statement.trim());
    const ran = original.filter(statement => !statements.includes(statement));
    if (!ran.length) {
        return null;
    }
    const consent = await ctx.consent(REGENERATE_CONSENT, {
        action:
            `${path.basename(first.file)} stopped part way in an earlier run, and ${ran.length} of its ` +
            `${original.length} statements have run. Replace it with the statements that are left, ` +
            'generated from the database, and keep the old file',
        file: first.file,
        statements,
    });
    if (consent !== true) {
        return incomplete([consent]);
    }
    // A later regeneration keeps the file that was generated first
    const kept = `${first.file}.orig`;
    if (!fs.existsSync(kept)) {
        fs.copyFileSync(first.file, kept);
    }
    // Replaced in one rename, so a crash never leaves the folder without the schema migration
    const written = `${first.file}.tmp`;
    fs.writeFileSync(written, regenerated.content);
    fs.renameSync(written, first.file);
    // The connection of the preflight loaded the migrations in this process. Without this, the run
    // would get the class of the old file from the module cache.
    delete createRequire(import.meta.url).cache[first.file];
    return { file: first.file, original: kept, statements: statements.length };
}

/**
 * Runs the migrations that have not run, with progress for each, and the log lines of the data
 * migrations. A failure names the migration that failed and how the next run continues.
 */
async function runUpgradeMigrations(
    core: V4ProjectCore,
    target: ProjectTarget,
    pending: UpgradeFile[],
    ctx: CommandContext,
    hooks: RunUpgradeHooks,
): Promise<{ migrationsRan: string[]; log: UpgradeRunOutput['log']; pausedBefore?: string } | ErrorResult> {
    const logger = new LogCollector();
    // Set by the callback, which TypeScript does not follow
    let current = null as string | null;
    let pausedBefore = null as string | null;
    let done = 0;
    const completed: string[] = [];
    const config = configOfTarget(target.project);
    try {
        const migrationsRan = await withCoreRunningInCli(() =>
            core.runMigrations(
                { ...config, logger },
                {
                    onMigration: event => {
                        const { migration, state } = event;
                        if (state === 'started' && hooks.pauseBefore?.(migration)) {
                            // The migration has not changed anything yet. Throwing stops the run here.
                            pausedBefore = migration;
                            throw new Error(`The run paused before ${migration}`);
                        }
                        hooks.onMigration?.(event);
                        if (state === 'done') {
                            completed.push(migration);
                        }
                        // The other migrations of the project that have not run also run, uncounted
                        if (!isUpgradeMigrationClass(migration)) {
                            ctx.progress(`${state === 'started' ? 'Running' : 'Ran'} ${migration}`);
                            current = state === 'started' ? migration : null;
                            return;
                        }
                        if (state === 'started') {
                            current = migration;
                            ctx.progress(`Running ${migration}`, done, pending.length);
                        } else {
                            current = null;
                            done++;
                            ctx.progress(`Ran ${migration}`, done, pending.length);
                        }
                    },
                },
            ),
        );
        return { migrationsRan, log: logger.lines };
    } catch (e) {
        if (pausedBefore) {
            return { migrationsRan: completed, log: logger.lines, pausedBefore };
        }
        const failedMigration = current;
        const file = failedMigration ? pending.find(f => isClassOfFile(failedMigration, f)) : undefined;
        return fail(runFailed, {
            migration: failedMigration,
            message: e instanceof Error ? e.message : String(e),
            resume: resumeHint(target.database.type, file),
        });
    }
}

/** How the next run continues after the migration of `file` failed. */
export function resumeHint(databaseType: string, file: UpgradeFile | undefined): string {
    const again = 'Fix the cause, then run "vendure migrate upgrade run" again';
    if (!file) {
        return `${again}. The migrations that ran are recorded, and it continues with the next one.`;
    }
    if (file.part === SCHEMA_PART && ['mysql', 'mariadb'].includes(databaseType)) {
        return (
            `${again}. On ${databaseType === 'mysql' ? 'MySQL' : 'MariaDB'} the statements of the schema ` +
            'migration which ran have been committed. The next run generates the migration again from the ' +
            `database, with the statements that are left, and keeps the old file as ${path.basename(file.file)}.orig.`
        );
    }
    if (['mysql', 'mariadb'].includes(databaseType) && !isDataPart(file.part)) {
        return (
            `${again}. On ${databaseType === 'mysql' ? 'MySQL' : 'MariaDB'} the statements of ` +
            `${path.basename(file.file)} which ran have been committed, and running them again can fail. ` +
            'Check which of its statements ran and remove them from the file, or restore the backup.'
        );
    }
    if (file.part === BEFORE_SCHEMA_PART) {
        return (
            `${again}. The upgrade steps of the plugins skip the work they did, and continue with the rest. ` +
            'Once the migration has run, the other upgrade migrations are generated and run.'
        );
    }
    if (file.part === 'order-pricing-backfill') {
        return `${again}. The orders it converted are kept, and it continues with the others.`;
    }
    if (isDataPart(file.part)) {
        return `${again}. The migration skips the data it migrated, and continues with the rest.`;
    }
    return `${again}. The migration was rolled back, and runs again.`;
}

/**
 * A logger for the run of the upgrade migrations, which keeps what the data migrations log. It is
 * a class, so that `mergeConfig()` takes it as it is, and does not merge it into the default
 * logger.
 */
export class LogCollector implements VendureLogger {
    readonly lines: UpgradeRunOutput['log'] = [];

    info(message: string): void {
        this.lines.push({ level: 'info', message });
    }

    warn(message: string): void {
        this.lines.push({ level: 'warn', message });
    }

    error(): void {
        // An error is thrown, and reported as runFailed
    }

    verbose(): void {
        // Only info and warnings are kept
    }

    debug(): void {
        // Only info and warnings are kept
    }
}
