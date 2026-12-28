import { describe, expect, it } from 'vitest';

import { formatEmailList, renderCheck } from './format';

describe('formatEmailList()', () => {
    it('marks emails that can be sent from the order page and emails without sample data', () => {
        const lines = formatEmailList([
            {
                type: 'order-shipped',
                label: 'Order shipped',
                event: 'FulfillmentStateTransitionEvent',
                hasSample: true,
                canSendFromOrder: true,
            },
            {
                type: 'custom',
                label: 'Custom',
                event: 'CustomEvent',
                hasSample: false,
                canSendFromOrder: false,
            },
        ]).split('\n');
        expect(lines[0]).toMatch(/^order-shipped .* order page$/);
        expect(lines[0]).not.toContain('no sample');
        expect(lines[1]).toMatch(/^custom .* \(no sample\)$/);
    });
});

describe('renderCheck()', () => {
    it('prints the warnings of an email that rendered', () => {
        const text = renderCheck({
            ok: true,
            results: [
                { type: 'quote-sent', languageCode: 'en', ok: true, subject: 'Your quote' },
                {
                    type: 'quote-reminder',
                    languageCode: 'en',
                    ok: true,
                    subject: 'Your quote',
                    warnings: ['The template does not render the extension point "quoteLineDetails"'],
                },
            ],
        });
        expect(text.split('\n')).toEqual([
            'OK   quote-sent (en): Your quote',
            'OK   quote-reminder (en): Your quote',
            '     Warning: The template does not render the extension point "quoteLineDetails"',
        ]);
    });
});
