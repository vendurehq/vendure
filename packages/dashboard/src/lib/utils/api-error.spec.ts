import { describe, expect, it } from 'vitest';

import { getUserFacingErrorMessage } from './api-error.js';
import { isForbiddenError } from './is-forbidden-error.js';

const apiError = (message: string, code?: string) =>
    Object.assign(new Error(message), { extensions: code ? { code } : undefined });

describe('getUserFacingErrorMessage', () => {
    it.each(['USER_INPUT_ERROR', 'FORBIDDEN', 'ENTITY_NOT_FOUND'])('returns the API message for %s', code => {
        expect(getUserFacingErrorMessage(apiError('The SKU "TEE" is already in use', code))).toBe(
            'The SKU "TEE" is already in use',
        );
    });

    it.each(['INTERNAL_SERVER_ERROR', 'GRAPHQL_VALIDATION_FAILED', 'BAD_USER_INPUT', 'UNAUTHORIZED'])(
        'returns nothing for %s',
        code => {
            expect(getUserFacingErrorMessage(apiError('Internal error: storeId', code))).toBe(undefined);
        },
    );

    it('returns nothing for an error without a code', () => {
        expect(getUserFacingErrorMessage(apiError('Http Status 502'))).toBe(undefined);
        expect(getUserFacingErrorMessage(new TypeError('Failed to fetch'))).toBe(undefined);
        expect(getUserFacingErrorMessage(null)).toBe(undefined);
    });
});

describe('isForbiddenError', () => {
    it('matches a missing session or permission only', () => {
        expect(isForbiddenError(apiError('Forbidden', 'FORBIDDEN'))).toBe(true);
        expect(isForbiddenError(apiError('Unauthorized', 'UNAUTHORIZED'))).toBe(true);
        expect(isForbiddenError(apiError('Invalid', 'USER_INPUT_ERROR'))).toBe(false);
        expect(isForbiddenError(null)).toBe(false);
    });
});
