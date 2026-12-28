import { describe, expect, it } from 'vitest';

import { CliPluginKeyRemovedError } from './cli-plugin.errors.js';
import { assertCliPlugin, defineCliPlugin } from './cli-plugin.js';

describe('assertCliPlugin()', () => {
    it('accepts a plugin with an id and an afterConsoleLink hook', () => {
        expect(() =>
            assertCliPlugin({ id: '@example/plugin', afterConsoleLink: async () => undefined }),
        ).not.toThrow();
    });

    it.each([
        ['commands', 'plugin.commands-removed', [{ name: 'extra', description: 'Extra', action: () => 0 }]],
        ['extendCommands', 'plugin.extend-commands-removed', [{ command: 'start', description: 'More' }]],
        ['rootOptions', 'plugin.root-options-removed', [{ long: '--token <token>', description: 'Token' }]],
    ])('refuses a plugin that declares %s, with %s', (key, code, value) => {
        let thrown: unknown;
        try {
            assertCliPlugin({ id: '@example/plugin', [key]: value });
        } catch (e) {
            thrown = e;
        }

        expect(thrown).toBeInstanceOf(CliPluginKeyRemovedError);
        expect(thrown).toMatchObject({ code, plugin: '@example/plugin' });
        expect((thrown as Error).message).toMatch(new RegExp(`^\\[${code}\\] .*"${key}"`));
    });

    // 3.x required `commands`, so a plugin that only runs a hook declares an empty one.
    it.each(['commands', 'extendCommands', 'rootOptions'])(
        'accepts an empty %s, which loses nothing',
        key => {
            expect(() => assertCliPlugin({ id: '@example/plugin', [key]: [] })).not.toThrow();
        },
    );

    it('refuses an afterConsoleLink that is neither a function nor a session-requesting hook', () => {
        expect(() => defineCliPlugin({ id: '@example/plugin', afterConsoleLink: {} as never })).toThrow(
            'afterConsoleLink must be a function or a session-requesting hook',
        );
    });

    it('refuses a plugin without an id', () => {
        expect(() => assertCliPlugin({ id: ' ' })).toThrow('CLI plugin id must be a non-empty string');
    });
});
