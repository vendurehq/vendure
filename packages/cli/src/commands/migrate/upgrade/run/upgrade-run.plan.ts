import { CommandContext, CommandPlan, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';
import path from 'node:path';

import { describeError } from '../../../../shared/describe-error.js';
import { upgradeOutputDir, upgradeRolling } from '../generate/generate-upgrade.js';
import { detectUpgradeState, isBeforeSchema } from '../phase.js';
import { BACKUP_CONSENT, backupConsentPreview } from '../preflight.js';
import { findUpgradeFiles } from '../upgrade-files.js';
import { openUpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';

import type { UpgradeRunInput } from './upgrade-run.schema.js';

/** The consent to run the upgrade migrations which the plan lists. */
export const RUN_CONSENT = 'runUpgrade';

/**
 * The consent to replace the schema migration of the upgrade with one generated again from the
 * database, after an earlier run of it stopped part way on MySQL or MariaDB.
 */
export const REGENERATE_CONSENT = 'regenerateSchema';

/**
 * Names the database, and the upgrade migrations that run, or the folder where they are written
 * first. The `backup` and `runUpgrade` consents cover both, so a consent given for one database
 * or one set of migrations never applies to another. Nothing to run needs no consent.
 */
export async function plan(input: UpgradeRunInput, ctx: CommandContext): Promise<CommandPlan | ErrorResult> {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    try {
        const { reader } = target.connection;
        const { phase } = await detectUpgradeState(reader);
        const outputDir = target.project ? upgradeOutputDir(input, ctx.cwd, target.project) : null;
        const files = outputDir ? findUpgradeFiles(outputDir, await reader.executedMigrations()) : [];
        const pending = files.filter(file => !file.applied);
        const rolling = upgradeRolling(target, input, files, outputDir ?? '');
        if (isErrorResult(rolling)) {
            return rolling;
        }
        const generate = isBeforeSchema(phase) && !pending.length;
        const work = generate || pending.length > 0;
        return {
            preview: {
                action: 'Upgrade the database to v4 with the upgrade migrations',
                ...backupConsentPreview(target.database),
                generateInto: generate ? outputDir : null,
                rolling,
                migrations: pending.map(file => path.basename(file.file)),
            },
            requiredConsents: work ? [BACKUP_CONSENT, RUN_CONSENT] : [],
        };
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
}
