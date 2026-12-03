import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { Job } from '../../../job-queue/job';
import { JobBuffer } from '../../../job-queue/job-buffer/job-buffer';
import { ApplyCollectionFiltersJobData } from '../../../service/services/collection.service';

/**
 * Merges the buffered `apply-collection-filters` jobs into one job per owner: one for the global
 * Collections and one for each Store's Collections, as the CollectionService enqueues them.
 */
export class CollectionJobBuffer implements JobBuffer<ApplyCollectionFiltersJobData> {
    readonly id = 'search-plugin-apply-collection-filters';

    collect(job: Job): boolean {
        return job.queueName === 'apply-collection-filters';
    }

    reduce(collectedJobs: Array<Job<ApplyCollectionFiltersJobData>>): Array<Job<any>> {
        const jobsByOwner = new Map<string, Array<Job<ApplyCollectionFiltersJobData>>>();
        for (const job of collectedJobs) {
            const storeId = job.data.ctx?.storeId;
            const key = storeId == null ? '' : String(storeId);
            jobsByOwner.set(key, [...(jobsByOwner.get(key) ?? []), job]);
        }
        return [...jobsByOwner.values()].map(jobs => this.merge(jobs));
    }

    private merge(jobs: Array<Job<ApplyCollectionFiltersJobData>>): Job<ApplyCollectionFiltersJobData> {
        const referenceJob = jobs[0];
        // An empty list means every Collection of the owner, so it covers the others
        const collectionIds = jobs.some(job => job.data.collectionIds.length === 0)
            ? []
            : unique(jobs.reduce((result, job) => [...result, ...job.data.collectionIds], [] as ID[]));
        // A job which re-reports all the variants of a Collection covers one which reports the changes
        const applyToChangedVariantsOnly = jobs.some(job => job.data.applyToChangedVariantsOnly === false)
            ? false
            : referenceJob.data.applyToChangedVariantsOnly;
        return new Job<ApplyCollectionFiltersJobData>({
            ...referenceJob,
            id: undefined,
            data: {
                collectionIds,
                ctx: referenceJob.data.ctx,
                applyToChangedVariantsOnly,
            },
        });
    }
}
