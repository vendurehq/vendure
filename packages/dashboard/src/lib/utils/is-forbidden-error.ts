import { getApiErrorCode } from './api-error.js';

/** Whether a GraphQL request failed because the request has no session or lacks permission. */
export function isForbiddenError(error: unknown): boolean {
    const code = getApiErrorCode(error);
    return code === 'FORBIDDEN' || code === 'UNAUTHORIZED';
}
