import { CommandContext, fail, failed, incomplete, isErrorResult } from '@vendure/common/lib/command';
import type { StoreMergeOptions, StoreMergePreview } from '@vendure/core';

import { describeConfigSource } from '../../../shared/load-project-config.js';
import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';
import { describeDatabase, openMigrationProject } from '../../migrate/migration-project.js';

import { mergeFailed } from './store-merge.errors.js';

export interface StoreMergeInput {
    config?: string;
    into: string;
    store: string[];
    as: 'markets' | 'sales-channels';
    apply?: boolean;
}

export function mergeOptions(input: StoreMergeInput): StoreMergeOptions {
    return {
        target: input.into,
        sources: input.store,
        mode: input.as === 'sales-channels' ? 'salesChannels' : 'markets',
    };
}

/**
 * Previews the merge with the project's own core: the merge itself, rolled back. A preview with
 * blockers fails, and nothing is merged. With `--apply`, the run asks for consent to that preview,
 * whose digest covers the config, the database and everything the merge does, and the core commits
 * the merge only if it equals the preview. A consent so never applies to a merge which the data
 * has changed since.
 */
export async function run(input: StoreMergeInput, ctx: CommandContext) {
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    const options = mergeOptions(input);
    let preview: StoreMergePreview;
    try {
        ctx.progress('Previewing the merge');
        preview = await withCoreRunningInCli(() =>
            requireProjectCore(ctx.cwd).previewStoreMergeOfDatabase(project.config, options),
        );
    } catch (e) {
        return fail(mergeFailed, { message: e instanceof Error ? e.message : String(e) });
    }
    if (preview.blocking.length) {
        return failed(preview);
    }
    if (!input.apply) {
        return preview;
    }
    const consent = await ctx.consent('mergeStores', {
        action: 'Merge the Stores',
        config: 'resolvedBy' in project ? describeConfigSource(project) : project.configPath,
        database: describeDatabase(project.config),
        merge: preview,
    });
    if (consent !== true) {
        return incomplete([consent]);
    }
    try {
        ctx.progress('Merging the Stores');
        return await withCoreRunningInCli(() =>
            requireProjectCore(ctx.cwd).mergeStoresOfDatabase(project.config, {
                ...options,
                expectedPreview: preview,
            }),
        );
    } catch (e) {
        return fail(mergeFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}
