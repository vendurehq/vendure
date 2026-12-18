import { describe, expect, it } from 'vitest';

import { mergePluginMessages } from './merge-plugin-messages.js';

// OSS-1813: a plugin and the dashboard share a message id when they use the same source text.
describe('mergePluginMessages', () => {
    it('keeps the dashboard translation when a plugin translates the same text differently', () => {
        const merged = mergePluginMessages(
            { messages: { time: ['Uhrzeit'] }, untranslated: [] },
            { messages: { time: ['Zeit'] }, untranslated: [] },
        );

        expect(merged).toEqual({ time: ['Uhrzeit'] });
    });

    it('keeps the dashboard translation when the plugin has no translation', () => {
        const merged = mergePluginMessages(
            { messages: { close: ['Schließen'] }, untranslated: [] },
            { messages: { close: ['Close'] }, untranslated: ['close'] },
        );

        expect(merged).toEqual({ close: ['Schließen'] });
    });

    it('keeps a dashboard translation that equals the source text', () => {
        const merged = mergePluginMessages(
            { messages: { name: ['Name'] }, untranslated: [] },
            { messages: { name: ['Bezeichnung'] }, untranslated: [] },
        );

        expect(merged).toEqual({ name: ['Name'] });
    });

    it('uses the plugin translation when the dashboard has none', () => {
        const merged = mergePluginMessages(
            { messages: { nextPage: ['Next page'] }, untranslated: ['nextPage'] },
            { messages: { nextPage: ['Nächste Seite'] }, untranslated: [] },
        );

        expect(merged).toEqual({ nextPage: ['Nächste Seite'] });
    });

    it('keeps the dashboard source text when neither has a translation', () => {
        const merged = mergePluginMessages(
            { messages: { 'fieldName.name': ['Name'] }, untranslated: ['fieldName.name'] },
            { messages: { 'fieldName.name': ['Title'] }, untranslated: ['fieldName.name'] },
        );

        expect(merged).toEqual({ 'fieldName.name': ['Name'] });
    });

    it('keeps the messages that only one of them has', () => {
        const merged = mergePluginMessages(
            { messages: { save: ['Speichern'] }, untranslated: [] },
            { messages: { tool: ['Werkzeug'], grants: ['Grants'] }, untranslated: ['grants'] },
        );

        expect(merged).toEqual({ save: ['Speichern'], tool: ['Werkzeug'], grants: ['Grants'] });
    });
});
