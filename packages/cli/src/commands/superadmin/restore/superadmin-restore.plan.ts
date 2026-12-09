import { CommandContext, CommandPlan, ErrorResult, isErrorResult } from '@vendure/common/lib/command';

import { describeConfigSource } from '../../../shared/load-project-config.js';
import { describeDatabase } from '../../migrate/migration-project.js';

import { openAdminProject } from './superadmin-restore.project.js';
import { RestoreSuperadminInput } from './superadmin-restore.schema.js';

/**
 * Names what the run would change: the administrator, the config and its database. The consent's
 * digest covers all three, so a consent given for one administrator or database never applies to
 * another.
 */
export async function plan(
    input: RestoreSuperadminInput,
    ctx: CommandContext,
): Promise<CommandPlan | ErrorResult> {
    const project = await openAdminProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    return {
        preview: {
            action:
                'Give the administrator SuperAdmin access and a new password, and end its sessions. ' +
                'A new administrator is created if none has the identifier, and a deleted one is restored',
            identifier: input.identifier,
            config: 'resolvedBy' in project ? describeConfigSource(project) : project.configPath,
            database: describeDatabase(project.config),
        },
        requiredConsents: ['restoreSuperadmin'],
    };
}
