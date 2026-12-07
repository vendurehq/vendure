import { CommandContext, fail, isErrorResult } from '@vendure/common/lib/command';

import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';
import { openMigrationProject } from '../migration-project.js';

import { previewFailed } from './migrate-channels.errors.js';

/**
 * Previews the data migration of the v3 Channels with the project's own core. It only reads: the
 * migration itself runs from the generated migration, with `vendure migrate run`.
 */
export async function run(
    input: { config?: string; defaultChannelAssignments?: 'global' | 'store' },
    ctx: CommandContext,
) {
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    ctx.progress('Reading the v3 Channels');
    try {
        return await withCoreRunningInCli(() =>
            requireProjectCore().previewChannelsMigrationOfDatabase(project.config, {
                defaultChannelAssignments: input.defaultChannelAssignments,
            }),
        );
    } catch (e) {
        return fail(previewFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}
