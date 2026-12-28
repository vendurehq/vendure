import { CommandContext, CommandPlan, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';

import { describeError } from '../../../../shared/describe-error.js';
import { detectUpgradeState } from '../phase.js';
import { BACKUP_CONSENT, backupConsentPreview } from '../preflight.js';
import type { UpgradeInput } from '../upgrade-input.js';
import { openUpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';
import { legacyChannelTables } from '../verify/upgrade-verify.findings.js';

/**
 * Names the database and its v3 tables that finish removes. The `backup` consent's digest covers
 * both, so a consent given for one database never applies to another. A database without the v3
 * tables needs no consent: finish does nothing there.
 */
export async function plan(input: UpgradeInput, ctx: CommandContext): Promise<CommandPlan | ErrorResult> {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    try {
        const { reader } = target.connection;
        const { phase } = await detectUpgradeState(reader);
        const legacyTables = phase === 'finish-pending' ? legacyChannelTables(await reader.tables()) : [];
        return {
            preview: {
                action: 'Remove the v3 tables of the Channels, which v3 servers need',
                ...backupConsentPreview(target.database),
                legacyTables,
            },
            requiredConsents: phase === 'finish-pending' ? [BACKUP_CONSENT] : [],
        };
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
}
