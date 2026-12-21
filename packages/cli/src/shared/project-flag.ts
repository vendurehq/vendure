import { Command } from 'commander';

import { resolveProjectRoot } from './project-root.js';

/** The option that selects the Vendure project of every command that takes one. */
export const PROJECT_FLAG = '--project';

/**
 * The command-line arguments that pass a `project` given as input, so a process started with the
 * input on stdin, such as a Developer MCP tool call, loads the plugins of the same project. Empty
 * without a `project`. Every command with a `project` input has the `--project` option.
 */
export function projectArgs(input: Record<string, unknown>): string[] {
    return typeof input.project === 'string' && input.project.trim() ? [PROJECT_FLAG, input.project] : [];
}

/**
 * The project whose plugins load, read from the command line before any plugin loads. It is the
 * directory of `--project`, or else the project that the file of `--config` belongs to. The plugins
 * of the working directory's project load when neither names a project.
 *
 * It does not check `--project`: an invalid directory is reported when the plugins load, and by
 * the command. A value that is missing is left to the full parse of the command line, which
 * reports it once.
 */
export function readProjectSelection(args: string[], cwd: string = process.cwd()): { project?: string } {
    const selection = new Command()
        .allowUnknownOption()
        .exitOverride()
        .configureOutput({ writeErr: () => undefined });
    selection.option(`${PROJECT_FLAG} <dir>`);
    selection.option('--config <path>');
    try {
        selection.parseOptions(args);
    } catch {
        return {};
    }
    const options = selection.opts<{ project?: string; config?: string }>();
    if (options.project !== undefined || options.config === undefined) {
        return { project: options.project };
    }
    const found = resolveProjectRoot(cwd, { config: options.config });
    return { project: found.kind === 'found' ? found.dir : undefined };
}
