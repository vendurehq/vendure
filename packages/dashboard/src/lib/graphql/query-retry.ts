import { GraphQLRequestError } from 'awesome-graphql-client';

const MAX_RETRIES = 1;

export const QUERY_RETRY_DELAY_MS = 1000;

/**
 * Whether a failed query is sent again. Until it gives up, the page shows its loading state, so a
 * query is repeated once, and only when the same request can succeed the second time.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
    return failureCount < MAX_RETRIES && canSucceedOnRetry(error);
}

function canSucceedOnRetry(error: unknown): boolean {
    if (error instanceof GraphQLRequestError) {
        if (error.extensions?.code === 'CHANNEL_NOT_FOUND') {
            // `api.query` has removed the invalid channel token, so the next request is a different one
            return true;
        }
        const answeredByApi = !!error.fieldErrors?.length;
        const { status } = error.response;
        return !answeredByApi && (status >= 500 || status === 408);
    }
    // `fetch` rejects with a TypeError when there is no answer, and with a TimeoutError when an
    // `AbortSignal.timeout()` ends the request
    return error instanceof TypeError || (error as Error | null)?.name === 'TimeoutError';
}
