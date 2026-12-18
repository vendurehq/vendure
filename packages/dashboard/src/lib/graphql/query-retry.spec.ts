import { QueryClient } from '@tanstack/react-query';
import { GraphQLRequestError } from 'awesome-graphql-client';
import { describe, expect, it, vi } from 'vitest';

import { shouldRetryQuery } from './query-retry.js';

/** An answer of the API with a GraphQL error, as `api.query` throws it. */
function graphQLError(code: string, status = 200) {
    const errors = [{ message: code, extensions: { code } }];
    return new GraphQLRequestError({
        query: '{ me { id } }',
        response: new Response(JSON.stringify({ errors }), { status }),
        message: code,
        extensions: { code },
        fieldErrors: errors,
    });
}

/** An answer without a GraphQL body, e.g. the error page of a proxy. */
function httpError(status: number) {
    return new GraphQLRequestError({
        query: '{ me { id } }',
        response: new Response('', { status }),
        message: `Http Status ${status}`,
    });
}

// OSS-1799: the default of 3 retries kept the loading state for 7 seconds before the error showed.
describe('shouldRetryQuery', () => {
    it.each([
        'FORBIDDEN',
        'UNAUTHORIZED',
        'ENTITY_NOT_FOUND',
        'USER_INPUT_ERROR',
        'GRAPHQL_VALIDATION_FAILED',
    ])('does not retry a %s answer', code => {
        expect(shouldRetryQuery(0, graphQLError(code))).toBe(false);
    });

    it('does not retry a GraphQL error that comes with a 5xx status', () => {
        expect(shouldRetryQuery(0, graphQLError('INTERNAL_SERVER_ERROR', 500))).toBe(false);
    });

    it.each([400, 401, 403, 404, 413, 429])('does not retry an HTTP %i', status => {
        expect(shouldRetryQuery(0, httpError(status))).toBe(false);
    });

    it.each([408, 500, 502, 503, 504])('retries an HTTP %i once', status => {
        expect(shouldRetryQuery(0, httpError(status))).toBe(true);
        expect(shouldRetryQuery(1, httpError(status))).toBe(false);
    });

    it('retries a dropped connection and a timeout once', () => {
        const dropped = new TypeError('Failed to fetch');
        const timedOut = new DOMException('The operation timed out.', 'TimeoutError');
        expect(shouldRetryQuery(0, dropped)).toBe(true);
        expect(shouldRetryQuery(1, dropped)).toBe(false);
        expect(shouldRetryQuery(0, timedOut)).toBe(true);
        expect(shouldRetryQuery(1, timedOut)).toBe(false);
    });

    // `api.query` removes the token of an unknown channel, so the second request has none.
    it('retries once after the channel token was rejected', () => {
        expect(shouldRetryQuery(0, graphQLError('CHANNEL_NOT_FOUND'))).toBe(true);
        expect(shouldRetryQuery(1, graphQLError('CHANNEL_NOT_FOUND'))).toBe(false);
    });

    it('does not retry any other error', () => {
        expect(shouldRetryQuery(0, new Error('No data'))).toBe(false);
        expect(shouldRetryQuery(0, new SyntaxError('Unexpected token <'))).toBe(false);
        expect(shouldRetryQuery(0, undefined)).toBe(false);
    });

    it.each([
        ['one request for a FORBIDDEN answer', graphQLError('FORBIDDEN'), 1],
        ['two requests for a dropped connection', new TypeError('Failed to fetch'), 2],
    ])('makes the query client send %s', async (_, error, requests) => {
        const client = new QueryClient();
        const queryFn = vi.fn().mockRejectedValue(error);

        await expect(
            client.fetchQuery({ queryKey: ['test'], queryFn, retry: shouldRetryQuery, retryDelay: 0 }),
        ).rejects.toBe(error);
        expect(queryFn).toHaveBeenCalledTimes(requests);
    });
});
