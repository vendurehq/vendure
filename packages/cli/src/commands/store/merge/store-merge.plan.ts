import { CommandContext, CommandPlan, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';

import { describeConfigSource } from '../../../shared/load-project-config.js';
import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';
import { describeDatabase, openMigrationProject } from '../../migrate/migration-project.js';

import { mergeFailed } from './store-merge.errors.js';
import { mergeOptions, StoreMergeInput } from './store-merge.run.js';

/**
 * With `--apply`, previews the merge, and asks for consent to that preview. Its digest covers the
 * config, the database and everything the merge does, so a consent never applies to a merge which
 * the data has changed since. Without `--apply` nothing is written, and nothing needs consent.
 */
export async function plan(input: StoreMergeInput, ctx: CommandContext): Promise<CommandPlan | ErrorResult> {
    if (!input.apply) {
        return { preview: { action: 'Preview the merge', ...mergeOptions(input) }, requiredConsents: [] };
    }
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    ctx.progress('Previewing the merge');
    try {
        const merge = await withCoreRunningInCli(() =>
            requireProjectCore().previewStoreMergeOfDatabase(project.config, mergeOptions(input)),
        );
        return {
            preview: {
                action: 'Merge the Stores',
                config: 'resolvedBy' in project ? describeConfigSource(project) : project.configPath,
                database: describeDatabase(project.config),
                merge,
            },
            // A merge with blockers writes nothing: the run reports them
            requiredConsents: merge.blocking.length ? [] : ['mergeStores'],
        };
    } catch (e) {
        return fail(mergeFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}
