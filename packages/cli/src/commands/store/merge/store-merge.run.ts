import { CommandContext, fail, failed, isErrorResult } from '@vendure/common/lib/command';
import type { StoreMergeOptions, StoreMergePreview } from '@vendure/core';

import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';
import { openMigrationProject } from '../../migrate/migration-project.js';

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
 * Previews the merge with the project's own core: the merge itself, rolled back. With `--apply`
 * the host has the consent to the preview of `plan()`. The run previews again, and the core
 * commits the merge only if it equals that preview. A preview with blockers fails, and nothing is
 * merged.
 */
export async function run(input: StoreMergeInput, ctx: CommandContext) {
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    const options = mergeOptions(input);
    try {
        ctx.progress('Previewing the merge');
        const preview: StoreMergePreview = await withCoreRunningInCli(() =>
            requireProjectCore().previewStoreMergeOfDatabase(project.config, options),
        );
        if (preview.blocking.length) {
            return failed(preview);
        }
        if (!input.apply) {
            return preview;
        }
        ctx.progress('Merging the Stores');
        return await withCoreRunningInCli(() =>
            requireProjectCore().mergeStoresOfDatabase(project.config, {
                ...options,
                expectedPreview: preview,
            }),
        );
    } catch (e) {
        return fail(mergeFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}
