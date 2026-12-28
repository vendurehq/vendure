import type { ManifestCommand } from '@vendure/common/lib/command/manifest';
import { Command } from 'commander';

import { registerMcpCommand } from '../commands/mcp/register-mcp-command.js';
import { resolveProjectRoot } from '../shared/project-root.js';

import { commandArguments, commandOptions, PROJECT_DIR_FLAG } from './command-flags.js';

/**
 * The project whose plugins load, read from the command line before any plugin loads. It is the
 * directory of `--dir`, or else the project that the file of `--config` belongs to. The plugins
 * of the working directory's project load when neither names a project.
 *
 * Only an option that a command of the CLI itself declares is read, so `coreCommands` are the
 * commands of the CLI's own manifest. In a command of a plugin, or one the CLI does not know,
 * `--dir` and `--config` can mean something else, such as an output directory, and belong to that
 * command alone. The same is true for an option that a plugin's extension adds to a command.
 *
 * It does not check `--dir`: an invalid directory is reported when the plugins load, and by
 * the command. A value that is missing is left to the full parse of the command line, which
 * reports it once.
 */
export function readProjectSelection(
    args: string[],
    coreCommands: readonly ManifestCommand[],
    cwd: string = process.cwd(),
): { project?: string } {
    let command: Command;
    try {
        command = coreCommandLine(coreCommands);
    } catch {
        // Commander refuses a command of the manifest. The full command line reports it, and the
        // commands it could still register, such as `vendure mcp`, keep working.
        return {};
    }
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
            .map((entry): unknown => entry.getOptionValue(name))
            .find((value): value is string => typeof value === 'string');
    const project = read('dir');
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
    // The options before the name of a command. `vendure --dir <dir> --help` lists the commands
    // of that project. The full parse refuses `--dir` before the name of a command.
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
        for (const { syntax } of commandArguments(coreCommand)) {
            command.argument(syntax);
        }
        // Only the flags: the full parse checks the values, and reports a wrong one.
        for (const { flags } of commandOptions(coreCommand)) {
            command.option(flags);
        }
    }
    return program;
}

function withProjectOptions(command: Command): Command {
    return command.option(`${PROJECT_DIR_FLAG} <dir>`).option('--config <path>');
}
