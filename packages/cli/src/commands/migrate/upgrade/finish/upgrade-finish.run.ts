import { CommandContext, ErrorResult, fail, failed, isErrorResult } from '@vendure/common/lib/command';
import type { VendureLogger } from '@vendure/core';
import fs from 'node:fs';
import path from 'node:path';

import { withCoreRunningInCli } from '../../../../shared/project-core.js';
import { defaultMigrationDir } from '../../migration-project.js';
import { configOfTarget, loadV4ProjectCore, V4ProjectCore } from '../upgrade-core.js';
import type { UpgradeInput } from '../upgrade-input.js';
import { openUpgradeTarget, UpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';
import type { UpgradeVerifyOutput } from '../verify/upgrade-verify.schema.js';
import {
    hasBlocker,
    readUpgradedDatabase,
    UpgradedDatabase,
    verifyUpgradedDatabase,
} from '../verify/verify-upgrade.js';

import { finishFailed, finishMigrationNotLoaded, finishNotReady } from './upgrade-finish.errors.js';
import type { UpgradeFinishInput, UpgradeFinishOutput } from './upgrade-finish.schema.js';

/** The name of the finish migration: its file is `<timestamp>-v4-upgrade-finish.ts`. */
export const FINISH_MIGRATION_NAME = 'v4-upgrade-finish';

/** The class name TypeORM records for a finish migration, as the generator names it. */
const FINISH_CLASS = /^V4UpgradeFinish\d+$/;
const FINISH_FILE = /^(\d+)-v4-upgrade-finish\.[cm]?[jt]s$/;

/**
 * Removes the v3 tables after a rolling deployment, once every v3 server has stopped: it checks
 * the database as `verify` does and refuses on a blocker, writes the finish migration with the
 * project's v4 core, and runs it. The host has already checked the `backup` consent. A database
 * without the v3 tables is left as it is, so running it again after it succeeded does nothing.
 */
export async function run(input: UpgradeFinishInput, ctx: CommandContext) {
    const read = await readTarget(input, ctx);
    if (isErrorResult(read)) {
        return read;
    }
    const { target, database, executed } = read;
    if (database.state.phase === 'migrated') {
        return {
            database: target.database,
            nothingToDo: true,
            migrationFile: null,
            migrationsRan: [],
            notApplied: [],
            phase: database.state.phase,
            findings: [],
            legacyTables: database.legacyTables,
        } satisfies UpgradeFinishOutput;
    }
    if (database.state.phase !== 'finish-pending' || !target.project) {
        return fail(finishNotReady, {});
    }
    const core = loadV4ProjectCore('finish', target, ctx.cwd);
    if (isErrorResult(core)) {
        return core;
    }
    // A finish migration that an earlier run wrote, and which has not run, is run, not written again
    const pendingFinish = (database.pendingMigrations ?? []).filter(name => FINISH_CLASS.test(name));
    ctx.progress('Checking the upgraded database');
    const before = await verifyUpgradedDatabase(core, target, {
        ...database,
        pendingMigrations:
            database.pendingMigrations && database.pendingMigrations.filter(name => !FINISH_CLASS.test(name)),
    });
    if (isErrorResult(before)) {
        return before;
    }
    if (hasBlocker(before)) {
        return failed(finishOutput(before, { migrationFile: null, migrationsRan: [], notApplied: [] }));
    }
    const outputDir = input.outputDir
        ? path.resolve(ctx.cwd, input.outputDir)
        : path.resolve(ctx.cwd, defaultMigrationDir(target.project.config));
    const config = configOfTarget(target.project);
    let migrationFile = findFinishFile(outputDir, executed) ?? null;
    const logger = new WarningCollector();
    let migrationsRan: string[];
    try {
        if (!migrationFile && !pendingFinish.length) {
            ctx.progress('Writing the finish migration');
            migrationFile =
                (await withCoreRunningInCli(() =>
                    core.generateV4UpgradeFinishMigration(config, {
                        name: FINISH_MIGRATION_NAME,
                        outputDir,
                        v4Upgrade: target.decisions.decisions,
                        v4UpgradeSteps: target.upgradeSteps,
                        v4UpgradeEntities: target.decisions.packageEntities,
                    }),
                )) ?? null;
        }
        ctx.progress('Running the finish migration');
        migrationsRan = await withCoreRunningInCli(() => core.runMigrations({ ...config, logger }));
    } catch (e) {
        return fail(finishFailed, { message: e instanceof Error ? e.message : String(e) });
    }
    if (!migrationsRan.some(name => FINISH_CLASS.test(name))) {
        return fail(finishMigrationNotLoaded, { file: migrationFile ?? outputDir });
    }
    const after = await verifyAfter(input, ctx, core);
    if (isErrorResult(after)) {
        return after;
    }
    const output = finishOutput(after, { migrationFile, migrationsRan, notApplied: logger.warnings });
    return hasBlocker(after) || after.phase !== 'migrated' ? failed(output) : output;
}

/** The phase, preflight and v3 tables of the target, with the names of the applied migrations. */
async function readTarget(
    input: UpgradeInput,
    ctx: CommandContext,
): Promise<{ target: UpgradeTarget; database: UpgradedDatabase; executed: string[] } | ErrorResult> {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    try {
        ctx.progress('Reading the database');
        const database = await readUpgradedDatabase(target);
        if (isErrorResult(database)) {
            return database;
        }
        return { target, database, executed: await target.connection.reader.executedMigrations() };
    } catch (e) {
        return fail(databaseUnreadable, { message: e instanceof Error ? e.message : String(e) });
    } finally {
        // Closed before the migration runs: on SQLite, an open read would block its writes
        await target.connection.close();
    }
}

/** Checks the database again once the finish migration has run. */
async function verifyAfter(
    input: UpgradeInput,
    ctx: CommandContext,
    core: V4ProjectCore,
): Promise<UpgradeVerifyOutput | ErrorResult> {
    const read = await readTarget(input, ctx);
    if (isErrorResult(read)) {
        return read;
    }
    return verifyUpgradedDatabase(core, read.target, read.database);
}

function finishOutput(
    verified: UpgradeVerifyOutput,
    ran: Pick<UpgradeFinishOutput, 'migrationFile' | 'migrationsRan' | 'notApplied'>,
): UpgradeFinishOutput {
    return {
        database: verified.database,
        nothingToDo: false,
        ...ran,
        phase: verified.phase,
        findings: verified.findings,
        legacyTables: verified.legacyTables,
    };
}

/**
 * A finish migration in the folder which the database has not applied: one an earlier run wrote,
 * which the `migrations` patterns did not load, for example before the project was built.
 */
export function findFinishFile(outputDir: string, executed: string[]): string | undefined {
    let files: string[];
    try {
        files = fs.readdirSync(outputDir);
    } catch {
        return undefined;
    }
    const applied = new Set(executed);
    return files
        .filter(file => {
            const match = FINISH_FILE.exec(file);
            return match && !applied.has(`V4UpgradeFinish${match[1]}`);
        })
        .sort((a, b) => a.localeCompare(b))
        .map(file => path.join(outputDir, file))
        .at(-1);
}

/**
 * A logger for the run of the finish migration, which keeps its warnings: the helpers of the
 * removal log what they did not apply, and the tables they kept, as warnings. It is a class, so
 * that `mergeConfig()` takes it as it is, and does not merge it into the default logger.
 */
export class WarningCollector implements VendureLogger {
    readonly warnings: string[] = [];

    warn(message: string): void {
        this.warnings.push(message);
    }

    error(): void {
        // Only the warnings are reported. An error is thrown, and reported as finishFailed.
    }

    info(): void {
        // Only the warnings are reported
    }

    verbose(): void {
        // Only the warnings are reported
    }

    debug(): void {
        // Only the warnings are reported
    }
}
