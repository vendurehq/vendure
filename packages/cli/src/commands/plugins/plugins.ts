import {
    addGlobalPlugin,
    getGlobalPluginAllowlist,
    readEnvPluginNames,
    removeGlobalPlugin,
} from '../../shared/cli-global-plugin-config.js';
import {
    addCliPluginToProjectConfig,
    readCliProjectPackageJson,
    removeCliPluginFromProjectConfig,
} from '../../shared/cli-plugin-project-config.js';
import { INSIDE_VENDURE_PROJECT, projectRootDir, resolveProjectRoot } from '../../shared/project-root.js';
import {
    CliPluginScopeKind,
    discoverCliPlugins,
    DiscoveredCliPlugin,
    getCliPluginScope,
    PluginScope,
    resolveCliProjectRoot,
} from '../../shared/resolve-cli-plugins.js';

/** One package in the output of `vendure plugins`. */
export type ListedCliPlugin = Pick<
    DiscoveredCliPlugin,
    | 'packageName'
    | 'scope'
    | 'status'
    | 'reason'
    | 'entryPath'
    | 'manifestPath'
    | 'manifestCommands'
    | 'manifestReason'
>;

/**
 * The discovered plugins, validated, with the reason for each package whose `defineCommand`
 * commands the merge refuses, such as a clash, so the list agrees with `vendure commands`.
 */
export async function listPlugins(): Promise<ListedCliPlugin[]> {
    const discovered = discoverCliPlugins({ validate: true });
    const { loadProjectCommands } = await import('../../command-host/manifest.js');
    const { refused } = await loadProjectCommands();
    return discovered.map(plugin => {
        const refusal = refused.find(entry => entry.package === plugin.packageName);
        const listed: ListedCliPlugin = {
            packageName: plugin.packageName,
            scope: plugin.scope,
            status: plugin.status,
            reason: plugin.reason,
            entryPath: plugin.entryPath,
            manifestPath: plugin.manifestPath,
            manifestCommands: plugin.manifestCommands,
            manifestReason: plugin.manifestReason,
        };
        if (!refusal || plugin.status !== 'enabled' || plugin.manifestReason) {
            return listed;
        }
        return { ...listed, manifestReason: `[${refusal.error.code}] ${refusal.error.message}` };
    });
}

/**
 * Which allowlist `add` and `remove` write to.
 *
 * `--global` is explicit. Otherwise the project is used when there is one,
 * because that is the narrower change and the one a developer in a repo means.
 * Outside a project the global list is the only one there is, so it is used
 * rather than reporting that no package.json was found — that is the whole
 * situation a globally installed CLI is run in.
 *
 * Undefined when the project's package.json is gone.
 */
export function resolveTargetScope(global: boolean): PluginScope | undefined {
    // The project root the loose question finds, not the plugin-config root: the latter falls back
    // to the nearest package.json whatever it contains, so in an unrelated npm
    // package it would answer 'project' and write vendure.cli.plugins into a
    // manifest that has nothing to do with Vendure.
    // Check the discovered directory so workspace members use their own list.
    const kind: CliPluginScopeKind =
        global || !projectRootDir(resolveProjectRoot(resolveCliProjectRoot(), INSIDE_VENDURE_PROJECT))
            ? 'global'
            : 'project';
    return getCliPluginScope(kind);
}

/** The allowlist as it currently stands in one scope. */
export function readEnabledPlugins(scope: CliPluginScopeKind): string[] {
    if (scope === 'global') {
        return getGlobalPluginAllowlist();
    }
    return readCliProjectPackageJson()?.packageJson.vendure?.cli?.plugins ?? [];
}

/** Whether the environment variable enables the package, which no command can change. */
export function enabledByEnvironment(packageName: string): boolean {
    return readEnvPluginNames().includes(packageName);
}

/** Adds the package to the allowlist of the scope, and returns the file that was written. */
export function enablePlugin(packageName: string, scope: CliPluginScopeKind): string {
    return scope === 'global'
        ? addGlobalPlugin(packageName).path
        : addCliPluginToProjectConfig(packageName).packageJsonPath;
}

/** Removes the package from the allowlist of the scope, and returns the file that was written. */
export function disablePlugin(packageName: string, scope: CliPluginScopeKind): string {
    return scope === 'global'
        ? removeGlobalPlugin(packageName).path
        : removeCliPluginFromProjectConfig(packageName).packageJsonPath;
}
