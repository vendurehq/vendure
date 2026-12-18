import { Job } from '../../../job-queue/job';
import { JobBuffer } from '../../../job-queue/job-buffer/job-buffer';
import { mergeSearchIndexScopes } from '../indexer/search-index-scope';
import { UpdateIndexQueueJobData, UpdateScopeJobData } from '../types';

/**
 * @description
 * Collects the `update-scope` jobs of the search index and merges them into one, whose scope is
 * the union of theirs: the price rows are merged per Market and variant, so a burst of changes to
 * the same variants, such as stock movements on a busy shop, is indexed once.
 */
export class SearchIndexJobBuffer implements JobBuffer<UpdateIndexQueueJobData> {
    readonly id = 'search-plugin-update-search-index';

    collect(job: Job<UpdateIndexQueueJobData>): boolean | Promise<boolean> {
        return job.queueName === 'update-search-index' && job.data.type === 'update-scope';
    }

    reduce(collectedJobs: Array<Job<UpdateIndexQueueJobData>>): Array<Job<any>> {
        const scopeJobs = collectedJobs.filter(job => job.data.type === 'update-scope') as Array<
            Job<UpdateScopeJobData>
        >;
        const otherJobs = collectedJobs.filter(job => job.data.type !== 'update-scope');
        if (!scopeJobs.length) {
            return otherJobs;
        }
        const referenceJob = scopeJobs[0];
        const merged = new Job<UpdateScopeJobData>({
            ...referenceJob,
            id: undefined,
            data: {
                type: 'update-scope',
                // The worker reads the rows by id, so the context only needs to be one of theirs
                ctx: referenceJob.data.ctx,
                scope: mergeSearchIndexScopes(...scopeJobs.map(job => job.data.scope)),
            },
        });
        return [...otherJobs, merged as Job];
    }
}
