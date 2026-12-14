import { describe, expect, it } from 'vitest';

import { readableFindingMessage } from './setup-checklist.js';

describe('readableFindingMessage', () => {
    it('calls the v3 default Store "the default store" instead of its code', () => {
        expect(
            readableFindingMessage(
                'The search index of Market "eur" of store "__default_channel__" holds 77 of its 88 product variant(s).',
                '__default_channel__',
            ),
        ).toBe(
            'The search index of Market "eur" of the default store holds 77 of its 88 product variant(s).',
        );
        expect(
            readableFindingMessage(
                'Store "__default_channel__" has no default shipping zone.',
                '__default_channel__',
            ),
        ).toBe('The default store has no default shipping zone.');
    });

    it('keeps the code of any other store', () => {
        const message = 'Market "uk" of store "uk-store" has no default shipping zone.';
        expect(readableFindingMessage(message, 'uk-store')).toBe(message);
    });
});
