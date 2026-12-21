import { CliPluginExtensionAccessor, RegisteredCliPluginExtension } from './cli-plugin-extension.js';
import { CliPlugin, getCliPluginExtensionEntries } from './cli-plugin.js';

/** The extensions of the loaded CLI plugins, in the order the plugins were added. */
export class CliPluginExtensions {
    private readonly pluginIds = new Set<string>();
    private readonly entries = new Map<string, RegisteredCliPluginExtension[]>();

    /**
     * Records the extensions of a loaded plugin. The id is what an extension is recorded against,
     * so a plugin whose id another plugin already has is refused whole, with nothing recorded.
     */
    add(plugin: CliPlugin): void {
        if (this.pluginIds.has(plugin.id)) {
            throw new Error(`Another CLI plugin is already registered under the id "${plugin.id}".`);
        }
        this.pluginIds.add(plugin.id);
        for (const { extensionPoint, extension } of getCliPluginExtensionEntries(plugin)) {
            const entries = this.entries.get(extensionPoint) ?? [];
            entries.push({ pluginId: plugin.id, extension });
            this.entries.set(extensionPoint, entries);
        }
    }

    get<T = unknown>(extensionPoint: string): ReadonlyArray<RegisteredCliPluginExtension<T>> {
        return [...(this.entries.get(extensionPoint) ?? [])] as Array<RegisteredCliPluginExtension<T>>;
    }
}

let accessor: CliPluginExtensionAccessor | undefined;

/**
 * Makes the extensions of the loaded CLI plugins available to the commands declared with
 * `defineCommand`, such as the `afterConsoleLink` hooks that `vendure console link` runs. The CLI
 * calls it once the plugins are registered.
 */
export function setPluginExtensionAccessor(next: CliPluginExtensionAccessor | undefined): void {
    accessor = next;
}

/** The extensions the loaded CLI plugins registered for `extensionPoint`. Empty before plugins load. */
export function getPluginExtensions<T = unknown>(
    extensionPoint: string,
): ReadonlyArray<RegisteredCliPluginExtension<T>> {
    return accessor ? accessor<T>(extensionPoint) : [];
}

let pluginProjectRoot: string | undefined;

/** Records the project whose CLI plugins the CLI loaded. The CLI calls it as it loads them. */
export function setPluginProjectRoot(projectRoot: string | undefined): void {
    pluginProjectRoot = projectRoot;
}

/** The project whose CLI plugins the CLI loaded. Undefined outside the CLI, or before plugins load. */
export function getPluginProjectRoot(): string | undefined {
    return pluginProjectRoot;
}
