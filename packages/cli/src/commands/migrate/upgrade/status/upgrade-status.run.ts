import { CommandContext, fail, failed, isErrorResult } from '@vendure/common/lib/command';

import { describeError } from '../../../../shared/describe-error.js';
import { upgradeEntityMapping } from '../decisions-file.js';
import { detectUpgradeState } from '../phase.js';
import { runPreflight } from '../preflight.js';
import type { UpgradeInput } from '../upgrade-input.js';
import { hasBeforeSchemaSteps, openUpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';

import type { UpgradeStatusOutput } from './upgrade-status.schema.js';

/**
 * Reads the phase of the upgrade from the database and runs the preflight checks. It fails when a
 * check finds a blocker, so a script can stop before it generates or runs the upgrade.
 */
export async function run(input: UpgradeInput, ctx: CommandContext) {
    const target = await openUpgradeTarget(input, ctx);
    if (isErrorResult(target)) {
        return target;
    }
    let output: UpgradeStatusOutput;
    try {
        ctx.progress('Reading the database');
        const state = await detectUpgradeState(target.connection.reader, {
            beforeSchemaSteps: hasBeforeSchemaSteps(target),
        });
        const preflight = await runPreflight({
            db: target.connection.reader,
            phase: state.phase,
            database: target.database,
            decisions: target.decisions,
            config: target.config,
            coreVersion: target.coreVersion,
        });
        output = {
            database: target.database,
            ...state,
            ...preflight,
            upgradeSteps: target.upgradeSteps.map(({ options: _options, ...step }) => step),
            pluginEntities: upgradeEntityMapping(target.decisions).entities,
            decisions: {
                file: target.decisions.file,
                exists: target.decisions.exists,
                entitiesSource: target.decisions.entitiesSource,
            },
        };
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
    return output.findings.some(f => f.severity === 'blocker') ? failed(output) : output;
}
