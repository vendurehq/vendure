export interface CancelJobResultCounts {
    /** The API returned the job as CANCELLED. */
    cancelled: number;
    /** The API returned the job in another state, because it settled before the cancellation. */
    settled: number;
    /** The request failed. The cancellation may still have been stored. */
    unconfirmed: number;
}

/**
 * Counts the results of `cancelJob` mutations by the state of the returned job, not by
 * whether the request succeeded.
 */
export function countCancelJobResults(
    results: Array<PromiseSettledResult<{ cancelJob: { state: string } }>>,
): CancelJobResultCounts {
    const counts: CancelJobResultCounts = { cancelled: 0, settled: 0, unconfirmed: 0 };
    for (const result of results) {
        if (result.status === 'rejected') {
            counts.unconfirmed++;
        } else if (result.value.cancelJob.state === 'CANCELLED') {
            counts.cancelled++;
        } else {
            counts.settled++;
        }
    }
    return counts;
}
