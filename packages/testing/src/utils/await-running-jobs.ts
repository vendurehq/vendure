import gql from 'graphql-tag';

import { SimpleGraphQLClient } from '../simple-graphql-client';

/**
 * @description
 * For mutations which trigger background jobs, this "pauses" the test until those jobs have
 * completed. The admin client must be logged in as an administrator who may read jobs.
 *
 * The jobs are not enqueued synchronously with the triggering mutation: the subscribers run
 * after the transaction commits (via the EventBus), and some paths debounce by up to 50ms. So
 * checking the queue once and stopping at the first empty result is unsafe — the job may simply
 * not have been enqueued yet, and the assertion then runs against a stale index.
 *
 * Instead we wait until the queue has been continuously empty for a confirmation window; any
 * in-flight job resets that window. The initial call counts as activity, so an empty queue must
 * still stay empty for the full window before we trust it — this catches jobs that appear after
 * we start polling. The window is sized above the search plugin's 50ms collection debounce and
 * widened under CI load, where enqueue latency is highest. Set `E2E_AWAIT_JOBS_CONFIRM_MS` to
 * change the window.
 *
 * @example
 * ```ts
 * await adminClient.query(UPDATE_PRODUCT, { input });
 * await awaitRunningJobs(adminClient);
 * ```
 *
 * @docsCategory testing
 * @since 4.0.0
 */
export async function awaitRunningJobs(
    adminClient: SimpleGraphQLClient,
    timeout: number = 5000,
    confirmMs: number = defaultConfirmMs(),
    pollMs = 50,
) {
    const startTime = Date.now();
    // The last time we saw unsettled jobs. Seeded with the start time so that a queue which is
    // already empty must remain empty for the whole confirmation window before we return.
    let lastActivity = startTime;

    for (;;) {
        const { totalItems: runningJobs, items } = await queryRunningJobs(adminClient);
        const now = Date.now();
        if (runningJobs > 0) {
            lastActivity = now;
        } else if (now - lastActivity >= confirmMs) {
            return;
        }
        if (now - startTime >= timeout) {
            throw new Error(
                `awaitRunningJobs timed out after ${timeout}ms with ${runningJobs} job(s) still running: ${items
                    .map(j => `${j.queueName} (${j.state}, ${j.duration}ms)`)
                    .join(', ')}`,
            );
        }
        await sleep(pollMs);
    }
}

/**
 * The confirmation window must comfortably exceed the largest enqueue delay in the system (the
 * search plugin buffers collection updates with a 50ms debounce) plus the event-emission latency,
 * which grows under CI load. Overridable via `E2E_AWAIT_JOBS_CONFIRM_MS` for tuning and for
 * exercising the race in tests (a value of 0 reproduces the historic flaky behaviour).
 */
function defaultConfirmMs(): number {
    if (process.env.E2E_AWAIT_JOBS_CONFIRM_MS !== undefined) {
        return +process.env.E2E_AWAIT_JOBS_CONFIRM_MS;
    }
    return process.env.CI ? 500 : 200;
}

interface RunningJobs {
    totalItems: number;
    items: Array<{ queueName: string; state: string; duration: number }>;
}

const GET_RUNNING_JOBS = gql`
    query AwaitRunningJobs($options: JobListOptions) {
        jobs(options: $options) {
            items {
                id
                queueName
                state
                duration
            }
            totalItems
        }
    }
`;

async function queryRunningJobs(adminClient: SimpleGraphQLClient): Promise<RunningJobs> {
    const { jobs } = await adminClient.query<{ jobs: RunningJobs }>(GET_RUNNING_JOBS, {
        options: { filter: { isSettled: { eq: false } } },
    });
    return jobs;
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
