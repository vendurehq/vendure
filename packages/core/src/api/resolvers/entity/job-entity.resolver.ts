import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Job } from '../../../job-queue/job';
import { redactJobData } from '../../../job-queue/redact-job-data';

@Resolver('Job')
export class JobEntityResolver {
    private readonly graphQlMaxInt = 2 ** 31 - 1;

    @ResolveField()
    async duration(@Parent() job: Job) {
        return Math.min(job.duration, this.graphQlMaxInt);
    }

    /**
     * Job data is returned to every administrator who can read jobs, SuperAdmin included, so
     * credentials are redacted from it and every serialized RequestContext in it is pruned.
     * `redactJobData()` returns a copy rather than mutating job.data, because a JobQueueStrategy
     * may hand out the live Job objects which the worker processes, and mutating them would
     * change the data of a job not yet processed.
     */
    @ResolveField()
    async data(@Parent() job: Job) {
        return redactJobData(job.data);
    }

    @ResolveField()
    async result(@Parent() job: Job) {
        return redactJobData(job.result);
    }

    @ResolveField()
    async error(@Parent() job: Job) {
        return redactJobData(job.error);
    }
}
