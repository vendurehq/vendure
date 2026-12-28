import { CommandContext, fail, failed, isErrorResult } from '@vendure/common/lib/command';
import path from 'node:path';

import { describeError } from '../../../../shared/describe-error.js';
import { readSavedCounts } from '../preview/upgrade-preview.run.js';
import { loadV4ProjectCore } from '../upgrade-core.js';
import { openUpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';

import type { UpgradeVerifyInput } from './upgrade-verify.schema.js';
import { hasBlocker, readUpgradedDatabase, verifyUpgradedDatabase } from './verify-upgrade.js';

/**
 * Checks a database after the upgrade migrations have run: the phase, the migrations that have
 * not run, the schema and the data checks of the project's v4 core, the counts against a saved
 * preview, and the SKU conflicts. It only reads. A blocker fails the run.
 */
export async function run(input: UpgradeVerifyInput, ctx: CommandContext) {
    const compareFile = input.compare ? path.resolve(ctx.cwd, input.compare) : undefined;
    const saved = compareFile ? readSavedCounts(compareFile) : undefined;
    if (isErrorResult(saved)) {
        return saved;
    }
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    let database;
    try {
        ctx.progress('Reading the database');
        database = await readUpgradedDatabase(target);
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
    if (isErrorResult(database)) {
        return database;
    }
    const core = loadV4ProjectCore('verify', target, ctx.cwd);
    if (isErrorResult(core)) {
        return core;
    }
    ctx.progress('Checking the upgraded database');
    const output = await verifyUpgradedDatabase(
        core,
        target,
        database,
        compareFile && saved ? { file: compareFile, counts: saved } : undefined,
    );
    if (isErrorResult(output)) {
        return output;
    }
    return hasBlocker(output) ? failed(output) : output;
}
