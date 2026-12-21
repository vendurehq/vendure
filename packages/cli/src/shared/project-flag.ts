import { Command } from 'commander';

import { resolveProjectRoot } from './project-root.js';

/** The option that selects the Vendure project of every command that takes one. */
export const PROJECT_FLAG = '--project';

/**
 * The first segment of each command whose plugins come from the project its `project` input
 * selects. The CLI reads the option from the command line before plugins load, so it decides
 * whose plugins load.
 */
const PLUGIN_PROJECT_COMMANDS = new Set([
    'build',
    'console',
    'dev',
    'devserver',
    'migrate',
    'schema',
    'seed',
    'start',
]);

/** Whether the command at `commandPath` takes its plugins from the project its `project` names. */
export function selectsPluginProject(commandPath: string[]): boolean {
    return PLUGIN_PROJECT_COMMANDS.has(commandPath[0] ?? '');
}

/**
 * The command-line arguments that pass a `project` given as input to a command that
 * {@link selectsPluginProject}, so a process started with the input on stdin, such as a Developer
 * MCP tool call, loads the plugins of the same project. Empty for any other command.
 */
export function projectArgs(commandPath: string[], input: Record<string, unknown>): string[] {
    return selectsPluginProject(commandPath) && typeof input.project === 'string' && input.project.trim()
        ? [PROJECT_FLAG, input.project]
        : [];
}

/**
 * The project that the command line selects, read before the plugins load so that the plugins of
 * that project are the ones that load: `--project` for `vendure dev`, `vendure console`,
 * `vendure schema` and the commands that work on the project of the working directory, and for `vendure schema` also the project of `--config`. `undefined` for any
 * other command.
 *
 * `project` is not checked here: an invalid selection is reported when the plugins load, and by
 * the command.
 */
export function readProjectSelection(
    args: string[],
    cwd: string = process.cwd(),
): { project?: string } | undefined {
    if (!selectsPluginProject(args)) {
        return undefined;
    }
    const selection = new Command().allowUnknownOption().exitOverride();
    selection.option(`${PROJECT_FLAG} <dir>`);
    selection.option('--config <path>');
    selection.parseOptions(args.slice(1));
    const options = selection.opts<{ project?: string; config?: string }>();
    if (options.project !== undefined || args[0] !== 'schema') {
        return { project: options.project };
    }
    const found = resolveProjectRoot(cwd, { config: options.config });
    return { project: found.kind === 'found' ? found.dir : undefined };
}
