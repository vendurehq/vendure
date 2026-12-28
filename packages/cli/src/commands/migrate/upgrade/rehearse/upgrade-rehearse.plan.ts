import { CommandContext, CommandPlan, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';
import path from 'node:path';

import { describeError } from '../../../../shared/describe-error.js';
import { upgradeOutputDir, upgradeRolling } from '../generate/generate-upgrade.js';
import { detectUpgradeState, isBeforeSchema } from '../phase.js';
import { databaseIdentity } from '../upgrade-database.js';
import { findUpgradeFiles } from '../upgrade-files.js';
import { databaseUnreadable } from '../upgrade.errors.js';

import { openRehearsalTarget } from './rehearse-target.js';
import type { UpgradeRehearseInput } from './upgrade-rehearse.schema.js';

/** The consent that the database of `--db-url` is a copy, which the rehearsal upgrades. */
export const REHEARSE_CONSENT = 'rehearseCopy';

/**
 * Names the copy, the database of the config that it is not, and the upgrade migrations that run,
 * or the folder where they are written first. The consent covers all of them, so a consent given
 * for one copy never applies to another. A copy with nothing left to run needs no consent. A copy
 * that is the database of the config is refused here, before any consent is asked.
 */
export async function plan(
    input: UpgradeRehearseInput,
    ctx: CommandContext,
): Promise<CommandPlan | ErrorResult> {
    const target = await openRehearsalTarget(input, ctx);
    if (isErrorResult(target)) {
        return target;
    }
    try {
        const { reader } = target.connection;
        const { phase } = await detectUpgradeState(reader);
        const outputDir = upgradeOutputDir(input, ctx.cwd, target.project);
        const files = findUpgradeFiles(outputDir, await reader.executedMigrations());
        const pending = files.filter(file => !file.applied);
        const rolling = upgradeRolling(target, input, files, outputDir);
        if (isErrorResult(rolling)) {
            return rolling;
        }
        const generate = isBeforeSchema(phase) && !pending.length;
        const work = generate || pending.length > 0 || phase === 'finish-pending';
        return {
            preview: {
                action: 'Rehearse the upgrade on a copy of the database, which the rehearsal upgrades',
                copy: target.database,
                notTheDatabaseOf: databaseIdentity(target.project.config.dbConnectionOptions),
                generateInto: generate ? outputDir : null,
                rolling,
                migrations: pending.map(file => path.basename(file.file)),
            },
            requiredConsents: work ? [REHEARSE_CONSENT] : [],
        };
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
}
