import { CommandPlan } from '@vendure/common/lib/command';

import { mergeOptions, StoreMergeInput } from './store-merge.run.js';

/**
 * Names the merge. The consent to `--apply` is asked for by `run()`, with the preview it commits:
 * only the run knows the preview, which it computes once.
 */
export function plan(input: StoreMergeInput): Promise<CommandPlan> {
    return Promise.resolve({
        preview: { action: input.apply ? 'Merge the Stores' : 'Preview the merge', ...mergeOptions(input) },
        requiredConsents: [],
    });
}
