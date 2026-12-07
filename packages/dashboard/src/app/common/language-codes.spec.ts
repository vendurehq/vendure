import { describe, expect, it } from 'vitest';

import { withDefaultLanguage } from './language-codes.js';

describe('withDefaultLanguage', () => {
    it('leaves out an empty list', () => {
        expect(withDefaultLanguage([], 'en')).toBeUndefined();
        expect(withDefaultLanguage(null, 'en')).toBeUndefined();
    });

    it('adds the default language to the list once', () => {
        expect(withDefaultLanguage(['de'], 'en')).toEqual(['de', 'en']);
        expect(withDefaultLanguage(['de', 'en'], 'en')).toEqual(['de', 'en']);
    });

    it('keeps the list as it is without a default', () => {
        expect(withDefaultLanguage(['de'], undefined)).toEqual(['de']);
    });
});
