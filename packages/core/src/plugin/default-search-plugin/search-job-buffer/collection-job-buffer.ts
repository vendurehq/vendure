import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { Job } from '../../../job-queue/job';
import { JobBuffer } from '../../../job-queue/job-buffer/job-buffer';
import { ApplyCollectionFiltersJobData } from '../../../service/services/collection.service';

/**
 * Merges the buffered `apply-collection-filters` jobs into one job. The job applies each
 * Collection in the context of its owner, so the jobs of any Store can be merged.
 */
export class CollectionJobBuffer implements JobBuffer<ApplyCollectionFiltersJobData> {
    readonly id = 'search-plugin-apply-collection-filters';

    collect(job: Job): boolean {
        return job.queueName === 'apply-collection-filters';
    }

    reduce(collectedJobs: Array<Job<ApplyCollectionFiltersJobData>>): Array<Job<any>> {
        const referenceJob = collectedJobs[0];
        // An empty list means every Collection, so it covers the others
        const collectionIds = collectedJobs.some(job => job.data.collectionIds.length === 0)
            ? []
            : unique(
                  collectedJobs.reduce((result, job) => [...result, ...job.data.collectionIds], [] as ID[]),
              );
        // A job which reports every variant of a Collection covers one which reports the changes
        const applyToChangedVariantsOnly = collectedJobs.some(
            job => job.data.applyToChangedVariantsOnly === false,
        )
            ? false
            : referenceJob.data.applyToChangedVariantsOnly;
        const batchedCollectionJob = new Job<ApplyCollectionFiltersJobData>({
            ...referenceJob,
            id: undefined,
            data: {
                collectionIds,
                ctx: referenceJob.data.ctx,
                applyToChangedVariantsOnly,
            },
        });
        return [batchedCollectionJob];
    }
}
