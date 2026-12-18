import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';

import {
    AmbiguousVendureProjectError,
    findCoreProjectCandidates,
    findCoreProjectDirectoryOf,
    hasCoreDependency,
    resolveCoreProjectDirectory,
} from '../utilities/monorepo-utils.js';

/**
 * The flag that selects the project directory of the commands that load the CLI plugins of that
 * project rather than of the working directory: `vendure dev` and the `vendure console` commands.
 * The CLI reads it from the command line before plugins load, so it decides whose plugins load.
 */
export const PROJECT_DIR_FLAG = '--dir';

/** The first segment of each command whose `dir` input selects the project its plugins load from. */
const PROJECT_DIR_COMMANDS = new Set(['dev', 'console']);

/** Whether the command at `commandPath` takes its plugins from the project its `dir` names. */
export function selectsPluginProject(commandPath: string[]): boolean {
    return PROJECT_DIR_COMMANDS.has(commandPath[0] ?? '');
}

/**
 * The command-line arguments that pass a `dir` given as input to a command that
 * {@link selectsPluginProject}, so a process started with the input on stdin, such as a Developer
 * MCP tool call, loads the plugins of the same project. Empty for any other command.
 */
export function projectDirArgs(commandPath: string[], input: Record<string, unknown>): string[] {
    return selectsPluginProject(commandPath) && typeof input.dir === 'string' && input.dir.trim()
        ? [PROJECT_DIR_FLAG, input.dir]
        : [];
}

/**
 * The flag that selects the project of `vendure schema`. `--dir` is taken there: it names the
 * output directory.
 */
export const SCHEMA_PROJECT_FLAG = '--project';

/** The flag that selects the project of the command at `commandPath`, or `undefined` for none. */
export function projectSelectionFlag(commandPath: string[]): string | undefined {
    if (selectsPluginProject(commandPath)) {
        return PROJECT_DIR_FLAG;
    }
    return commandPath[0] === 'schema' ? SCHEMA_PROJECT_FLAG : undefined;
}

/**
 * The directory of the Vendure project that `vendure schema` runs against, or `undefined` for the
 * project at the working directory. It is the `--project` option, else the project that the
 * `--config` file belongs to, which lets the command run from the root of a monorepo that has
 * several projects. Paths are relative to `cwd`.
 *
 * Throws when `project` is not a directory with a package.json that depends on `@vendure/core`,
 * and when no option selects one of the several projects of a workspace.
 */
export function resolveSchemaProjectDirectory(
    cwd: string,
    options: { project?: string; config?: string },
): string | undefined {
    if (options.project !== undefined) {
        return resolveCoreProjectDirectory(cwd, options.project, SCHEMA_PROJECT_FLAG);
    }
    if (options.config !== undefined) {
        const configFile = path.resolve(cwd, options.config);
        // A config that is not a path of its own, such as a file name to find in the project,
        // names no project.
        const configProject = fs.existsSync(configFile) ? findCoreProjectDirectoryOf(configFile) : undefined;
        if (configProject) {
            return configProject;
        }
    }
    // Neither names a project. A directory that is not a project itself, such as the root of a
    // monorepo, has its one project, or else says which to select. The projects are found
    // without a `workspaces` field too, so the first of several is never picked.
    if (hasCoreDependency(cwd)) {
        return undefined;
    }
    const candidates = findCoreProjectCandidates(cwd);
    if (candidates.length > 1) {
        throw new AmbiguousVendureProjectError(
            `Multiple Vendure projects found in "${cwd}": ${candidates.join(', ')}. ` +
                `Use ${SCHEMA_PROJECT_FLAG} <dir> to select one.`,
        );
    }
    return candidates.length === 1 ? path.resolve(cwd, candidates[0]) : undefined;
}

/**
 * The project that the command line selects, read before the plugins load so that the plugins of
 * that project are the ones that load: `--dir` for `vendure dev` and `vendure console`, and
 * `--project` or the project of `--config` for `vendure schema`. `undefined` for any other command.
 *
 * `project` is not checked here: an invalid selection is reported when the plugins load, and by
 * the command. `ambiguous` is set when `vendure schema` finds several projects and none is selected.
 */
export function readProjectSelection(
    args: string[],
    cwd: string = process.cwd(),
): { projectFlag: string; project?: string; ambiguous?: boolean } | undefined {
    const projectFlag = projectSelectionFlag(args);
    if (!projectFlag) {
        return undefined;
    }
    const selection = new Command().allowUnknownOption().exitOverride();
    selection.option(`${projectFlag} <dir>`);
    if (projectFlag === SCHEMA_PROJECT_FLAG) {
        selection.option('--config <path>');
    }
    selection.parseOptions(args.slice(1));
    const options = selection.opts<{ dir?: string; project?: string; config?: string }>();
    if (projectFlag === PROJECT_DIR_FLAG) {
        return { projectFlag, project: options.dir };
    }
    if (options.project !== undefined) {
        return { projectFlag, project: options.project };
    }
    try {
        return { projectFlag, project: resolveSchemaProjectDirectory(cwd, { config: options.config }) };
    } catch (e) {
        // Several projects, none selected. The command reports it.
        return e instanceof AmbiguousVendureProjectError ? { projectFlag, ambiguous: true } : { projectFlag };
    }
}
