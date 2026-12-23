import { CommandContext, fail, failed, incomplete, isErrorResult } from '@vendure/common/lib/command';

import { describeError } from '../../../../shared/describe-error.js';
import { detectUpgradeState, isBeforeSchema, UpgradeState } from '../phase.js';
import type { Finding } from '../preflight.js';
import { loadV4ProjectCore } from '../upgrade-core.js';
import { BEFORE_SCHEMA_PART, findUpgradeFiles, UpgradeFile } from '../upgrade-files.js';
import { hasBeforeSchemaSteps, openUpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';

import {
    checkBeforeGenerate,
    generateRefusal,
    leftTimestampFindings,
    markedStatementFindings,
    upgradeOutputDir,
    upgradeRolling,
    writeUpgradeMigrations,
} from './generate-upgrade.js';
import { upgradeDatabaseEmpty, upgradeFilesMissing } from './upgrade-generate.errors.js';
import type { UpgradeGenerateInput, UpgradeGenerateOutput } from './upgrade-generate.schema.js';

const RUN_NEXT = {
    description: 'Run the upgrade migrations, after consent that the database has a backup',
    path: ['migrate', 'upgrade', 'run'],
    input: {},
};

const RUN_BEFORE_SCHEMA_NEXT = {
    description:
        'Run the 0-prepare migration of the upgrade steps of the plugins, after consent that the database ' +
        'has a backup. The other upgrade migrations are generated once it has run: "run" generates and ' +
        'runs them too, or run "generate" again to review them first',
    path: ['migrate', 'upgrade', 'run'],
    input: {},
};

/**
 * Writes the migrations that upgrade a v3 database to v4, with the project's v4 core and the
 * decisions file. It first runs the preflight and the previews, and writes nothing on a blocker or
 * on a decision the decisions file does not answer. When the folder holds upgrade migrations which
 * the database has not applied, it writes nothing and lists them, so running it again is safe. On
 * a database whose upgrade has run, it does nothing.
 */
export async function run(input: UpgradeGenerateInput, ctx: CommandContext) {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    if (!target.project) {
        await target.connection.close();
        throw new Error('generate loads the config of the project');
    }
    const outputDir = upgradeOutputDir(input, ctx.cwd, target.project);
    let state: UpgradeState;
    let executed: string[];
    let files: UpgradeFile[];
    let pending: UpgradeFile[];
    let findings: Finding[] = [];
    try {
        ctx.progress('Reading the database');
        state = await detectUpgradeState(target.connection.reader, {
            beforeSchemaSteps: hasBeforeSchemaSteps(target),
        });
        executed = await target.connection.reader.executedMigrations();
        files = findUpgradeFiles(outputDir, executed);
        pending = files.filter(file => !file.applied);
        if (isBeforeSchema(state.phase) && !pending.length) {
            const checked = await checkBeforeGenerate(target, ctx);
            if (isErrorResult(checked)) {
                return checked;
            }
            findings = checked;
        }
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        // Closed before the migrations are generated: on SQLite, an open read would block them
        await target.connection.close();
    }
    const rolling = upgradeRolling(target, input, files, outputDir);
    if (isErrorResult(rolling)) {
        return rolling;
    }
    const output = (listed: UpgradeFile[], wrote: boolean): UpgradeGenerateOutput => ({
        database: target.database,
        phase: state.phase,
        nothingToDo: false,
        written: wrote,
        outputDir,
        files: listed.map(f => f.file),
        rolling,
        findings: [...findings, ...leftTimestampFindings(listed), ...markedStatementFindings(listed)],
        next: !listed.length
            ? null
            : listed.every(f => f.part === BEFORE_SCHEMA_PART)
              ? RUN_BEFORE_SCHEMA_NEXT
              : RUN_NEXT,
    });
    if (state.phase === 'empty') {
        return fail(upgradeDatabaseEmpty, {});
    }
    if (pending.length) {
        return output(pending, false);
    }
    if (state.phase === 'migrated' || state.phase === 'finish-pending') {
        return { ...output([], false), nothingToDo: true, outputDir: null, next: state.next };
    }
    if (state.phase === 'in-progress') {
        return fail(upgradeFilesMissing, { outputDir });
    }
    const refusal = generateRefusal(findings);
    if (refusal) {
        return 'blocked' in refusal
            ? failed(output([], false))
            : incomplete(refusal.needs, output([], false));
    }
    const core = loadV4ProjectCore('generate', target, ctx.cwd);
    if (isErrorResult(core)) {
        return core;
    }
    ctx.progress('Writing the upgrade migrations');
    const written = await writeUpgradeMigrations(core, target, input, { outputDir, executed });
    return isErrorResult(written) ? written : output(written, true);
}
