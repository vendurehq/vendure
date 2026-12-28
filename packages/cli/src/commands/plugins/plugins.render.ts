import pc from 'picocolors';

import { scopeSuffix } from './plugins.errors.js';
import type { ListedCliPlugin } from './plugins.js';

type PluginsOutput =
    | { plugins: ListedCliPlugin[] }
    | { packageName: string; scope: 'global' | 'project'; enabled: boolean; file: string };

/**
 * The list, one tab-separated record a package with its commands indented under it, or the change
 * that `add` or `remove` made.
 */
export function render(output: PluginsOutput): string {
    if (!('plugins' in output)) {
        const verb = output.enabled ? 'Enabled' : 'Disabled';
        return `${verb} CLI plugin ${pc.cyan(output.packageName)} ${scopeSuffix(output.scope)}\nWrote ${output.file}`;
    }
    if (output.plugins.length === 0) {
        return 'No CLI plugins discovered.';
    }
    const lines: string[] = [];
    for (const plugin of output.plugins) {
        const detail =
            plugin.status === 'failed' && plugin.reason
                ? ` — ${plugin.reason}`
                : plugin.manifestReason
                  ? ` — its defineCommand commands are not loaded: ${plugin.manifestReason}`
                  : '';
        lines.push(`${plugin.packageName}\t${plugin.scope}\t${plugin.status}${detail}`);
        const commands = plugin.manifestCommands ?? [];
        if (commands.length > 0) {
            // Indented under its package, so each plugin's first line stays a single
            // tab-separated record for anything parsing this output.
            lines.push(`\tcommands: ${commands.join(', ')}`);
        }
    }
    return lines.join('\n');
}
