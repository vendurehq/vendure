import { describe, expect, it } from 'vitest';

import { getSavedViewErrorMessage, SavedViewError } from './saved-view-error.js';

describe('getSavedViewErrorMessage', () => {
    it('returns the reason the server gave in the result of the write', () => {
        expect(getSavedViewErrorMessage(new SavedViewError('Insufficient permissions'))).toBe(
            'Insufficient permissions',
        );
    });

    it('returns nothing for a failed request', () => {
        expect(getSavedViewErrorMessage(new TypeError('Failed to fetch'))).toBe(undefined);
    });
});
