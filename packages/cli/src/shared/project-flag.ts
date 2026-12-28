import type { JsonSchema } from '@vendure/common/lib/command';
import type { ManifestCommand } from '@vendure/common/lib/command/manifest';
import { Command } from 'commander';

import { fieldFlags, HOST_FLAGS } from '../command-host/command-flags.js';
import { kebab } from '../command-host/naming.js';
import { registerMcpCommand } from '../commands/mcp/register-mcp-command.js';

import { resolveProjectRoot } from './project-root.js';

/** The option that selects the Vendure project of every command of the CLI that takes one. */
export const PROJECT_FLAG = '--project';

/**
 * The command-line arguments that pass a `project` given as input, so a process started with the
 * input on stdin, such as a Developer MCP tool call, loads the plugins of the same project. Empty
 * without a `project`. Every command with a `project` input has the `--project` option. For a plugin
 * command it selects no project, and only repeats the value of the input.
 */
export function projectArgs(input: Record<string, unknown>): string[] {
    return typeof input.project === 'string' && input.project.trim() ? [PROJECT_FLAG, input.project] : [];
}

/**
 * The project whose plugins load, read from the command line before any plugin loads. It is the
 * directory of `--project`, or else the project that the file of `--config` belongs to. The plugins
 * of the working directory's project load when neither names a project.
 *
 * Only an option that a command of the CLI itself declares is read, so `coreCommands` are the
 * commands of the CLI's own manifest. In a command of a plugin, or one the CLI does not know,
 * `--project` can mean something else, such as the slug of a Vendure Cloud project, and belongs to
 * that command alone. The same is true for an option that a plugin's extension adds to a command.
 *
 * It does not check `--project`: an invalid directory is reported when the plugins load, and by
 * the command. A value that is missing is left to the full parse of the command line, which
 * reports it once.
 */
export function readProjectSelection(
    args: string[],
    coreCommands: readonly ManifestCommand[],
    cwd: string = process.cwd(),
): { project?: string } {
    let command = coreCommandLine(coreCommands);
    const parsed = [command];
    try {
        // Commander's own dispatch: each command reads its options and passes the rest on.
        let { operands, unknown } = command.parseOptions(args);
        for (let child = childOf(command, operands[0]); child; child = childOf(command, operands[0])) {
            command = child;
            parsed.unshift(command);
            ({ operands, unknown } = command.parseOptions([...operands.slice(1), ...unknown]));
        }
        // A name that is no command of the CLI under this one, such as `foo` in `mcp foo`, can be a
        // command that a plugin adds to it.
        const mayBePlugin = command.parent !== null && command.commands.length > 0;
        if (mayBePlugin && operands.length > command.registeredArguments.length) {
            return {};
        }
    } catch {
        // An option without its value, which is the last argument. The options before it are read.
    }
    // The option of the command that runs wins over the same option of a command above it.
    const read = (name: string) =>
        parsed
            .map(entry => entry.getOptionValue(name) as unknown)
            .find(value => typeof value === 'string') as string | undefined;
    const project = read('project');
    const config = read('config');
    if (project !== undefined || config === undefined) {
        return { project };
    }
    const found = resolveProjectRoot(cwd, { config });
    return { project: found.kind === 'found' ? found.dir : undefined };
}

function childOf(command: Command, name: string | undefined): Command | undefined {
    return command.commands.find(child => child.name() === name);
}

/** The commands of the CLI itself with their options, to parse a command line without running it. */
function coreCommandLine(coreCommands: readonly ManifestCommand[]): Command {
    // Set before any command is added, because Commander copies both into each one.
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined });
    // The options before the name of a command. `vendure --project <dir> --help` lists the commands
    // of that project. The full parse refuses `--project` before the name of a command.
    withProjectOptions(program).passThroughOptions();
    program.helpOption(false).option('-h, --help').option('-V, --version');
    // Commander's own `help`, which no plugin may declare.
    withProjectOptions(program.command('help'));
    registerMcpCommand(program);
    for (const coreCommand of coreCommands) {
        let command = program;
        for (const segment of coreCommand.path) {
            command = childOf(command, segment) ?? command.command(segment);
        }
        for (const field of coreCommand.cli.positional ?? []) {
            command.argument(`[${field}]`);
        }
        for (const [field, schema] of Object.entries(coreCommand.input.properties ?? {})) {
            const { flags, negatable } = fieldFlags(coreCommand, field, schema as JsonSchema);
            command.option(flags);
            if (negatable) {
                command.option(`--no-${kebab(field)}`);
            }
        }
        for (const flags of Object.values(HOST_FLAGS)) {
            command.option(flags);
        }
    }
    return program;
}

function withProjectOptions(command: Command): Command {
    return command.option(`${PROJECT_FLAG} <dir>`).option('--config <path>');
}
