import { JobState } from '@vendure/common/lib/generated-types';
import type { SimpleGraphQLClient } from '@vendure/testing';

import { graphql } from '../graphql/graphql-admin';

const getJobStateDocument = graphql(`
    query GetJobState($jobId: ID!) {
        job(jobId: $jobId) {
            id
            state
        }
    }
`);

/**
 * Polls a job until it is completed, and throws when it fails, is cancelled or does not complete
 * within about ten seconds.
 */
export async function waitForJobToComplete(adminClient: SimpleGraphQLClient, jobId: string) {
    for (let i = 0; i < 100; i++) {
        const { job } = await adminClient.query(getJobStateDocument, { jobId });
        if (job?.state === JobState.COMPLETED) {
            return;
        }
        if (job?.state === JobState.FAILED || job?.state === JobState.CANCELLED) {
            throw new Error(`The job ended in state ${job.state}`);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('The job did not complete');
}
