import type { CommandErrorDefinition } from '@vendure/common/lib/command';

import type { ConsoleLinkHookRegistration } from '../commands/console/console-link-hook.js';

import {
    CliPluginKeyRemovedError,
    pluginCommandsRemoved,
    pluginExtendCommandsRemoved,
    pluginRootOptionsRemoved,
} from './cli-plugin.errors.js';

/**
 * A CLI plugin runs a hook after `vendure console link`.
 *
 * Packages declare their plugin entry in `package.json`:
 *
 * ```json
 * {
 *   "vendure": {
 *     "cliPlugin": "./dist/cli-plugin.js"
 *   }
 * }
 * ```
 *
 * A plugin package adds commands with `defineCommand`, and extends the CLI's
 * commands with `defineCommandExtension`. It lists the command manifest it
 * builds from them as `vendure.commandManifest` and
 * `vendure.commandDefinitions`. The `commands`, `extendCommands` and
 * `rootOptions` keys of 3.x are no longer read, and a plugin that still
 * declares one of them is refused.
 *
 * @since 3.8.0
 */
export interface CliPlugin {
    /**
     * Stable plugin id, typically the npm package name (e.g. `@vendure/cloud`).
     */
    id: string;
    /**
     * Runs after `vendure console link` has written the Project Link Manifest,
     * for a plugin that has its own setup to do once a project is linked.
     *
     * This is not a way to take the command over. `vendure console link` stays
     * the one implementation of linking, so every project links the same way
     * whether or not a plugin is installed.
     *
     * @since 3.8.0
     */
    afterConsoleLink?: ConsoleLinkHookRegistration;
}

interface CliPluginExtensionEntry {
    extensionPoint: string;
    extension: unknown;
}

export function getCliPluginExtensionEntries(plugin: CliPlugin): CliPluginExtensionEntry[] {
    return plugin.afterConsoleLink
        ? [{ extensionPoint: 'afterConsoleLink', extension: plugin.afterConsoleLink }]
        : [];
}

/**
 * The plugin capabilities this build of the CLI understands.
 *
 * Entries name capabilities, not only keys of {@link CliPlugin}.
 *
 * A plugin that resolves an older `@vendure/cli` than it was written against is
 * not told so. {@link assertCliPlugin} ignores keys it does not know, so a
 * plugin declaring `afterConsoleLink` loads cleanly on a build that does not
 * have it, and then quietly runs no hook. A silent no-op is worse than a
 * refusal, and this is how a plugin refuses:
 *
 * @example
 * ```ts
 * import * as cli from '@vendure/cli';
 *
 * // Older builds export no such constant, so `undefined` is itself the answer.
 * const supported = cli.CLI_PLUGIN_EXTENSION_POINTS ?? [];
 * if (!supported.includes('afterConsoleLink')) {
 *     throw new Error(
 *         'This @vendure/cli is too old to run afterConsoleLink hooks. Upgrade it, ' +
 *             'or the credentials this plugin sets up after linking are never written.',
 *     );
 * }
 * ```
 *
 * `commandManifest` is the ability to load the `defineCommand` commands and
 * `defineCommandExtension` extensions a package declares through
 * `vendure.commandManifest` and `vendure.commandDefinitions` in its
 * `package.json`.
 *
 * Version 4.0.0 removed `commands`, `subcommands`, `requiresProject`,
 * `rootOptions` and `extendCommands`. A plugin that checks for one of them
 * learns from its absence that it has to use `defineCommand`,
 * `defineCommandGroup` or `defineCommandExtension` instead.
 *
 * @since 3.8.0
 */
export const CLI_PLUGIN_EXTENSION_POINTS: readonly string[] = Object.freeze([
    'afterConsoleLink',
    'commandManifest',
]);

/**
 * The 3.x keys this version refuses rather than ignores. Ignoring one would load the plugin with
 * none of what it declared there, and nothing would say why.
 */
const REMOVED_KEYS: ReadonlyArray<{ key: string; error: CommandErrorDefinition<{ plugin: string }> }> = [
    { key: 'commands', error: pluginCommandsRemoved },
    { key: 'extendCommands', error: pluginExtendCommandsRemoved },
    { key: 'rootOptions', error: pluginRootOptionsRemoved },
];

export function assertCliPlugin(value: unknown): asserts value is CliPlugin {
    if (!value || typeof value !== 'object') {
        throw new Error('CLI plugin must be an object');
    }
    const plugin = value as Partial<CliPlugin> & Record<string, unknown>;
    if (typeof plugin.id !== 'string' || plugin.id.trim().length === 0) {
        throw new Error('CLI plugin id must be a non-empty string');
    }
    for (const { key, error } of REMOVED_KEYS) {
        assertKeyRemoved(plugin.id, plugin[key], error);
    }

    if (
        plugin.afterConsoleLink !== undefined &&
        typeof plugin.afterConsoleLink !== 'function' &&
        (!plugin.afterConsoleLink ||
            typeof plugin.afterConsoleLink !== 'object' ||
            plugin.afterConsoleLink.requiresSession !== true ||
            typeof plugin.afterConsoleLink.hook !== 'function')
    ) {
        throw new TypeError(
            `CLI plugin "${plugin.id}" afterConsoleLink must be a function or a session-requesting hook`,
        );
    }
}

/**
 * Refuses a key of a 3.x plugin. An empty array is accepted: 3.x required `commands`, so a plugin
 * that only runs a hook declares `commands: []`, and an empty array of any of them loses nothing.
 */
function assertKeyRemoved(
    pluginId: string,
    value: unknown,
    error: CommandErrorDefinition<{ plugin: string }>,
): void {
    if (value === undefined || (Array.isArray(value) && value.length === 0)) {
        return;
    }
    throw new CliPluginKeyRemovedError(pluginId, error);
}

/**
 * Validates and returns a CLI plugin definition for export from a plugin package.
 *
 * @since 3.8.0
 */
export function defineCliPlugin(plugin: CliPlugin): CliPlugin {
    assertCliPlugin(plugin);
    return plugin;
}
