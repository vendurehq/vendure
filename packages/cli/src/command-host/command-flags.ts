import type { JsonSchema } from '@vendure/common/lib/command';
import { flagValueSyntax, ManifestCommand } from '@vendure/common/lib/command/manifest';
import { Command, Option } from 'commander';

import { kebab } from './naming.js';

/**
 * The option that selects the directory of the Vendure project, on every command of the CLI that
 * takes one, and in the `dir` field of its input.
 *
 * It is never `--project`. That name is reserved for a Vendure Cloud or Console project, by its id
 * or slug: `vendure console link` uses it, and so do the commands of `@vendure/cloud`, which also
 * extends commands of the CLI. With one meaning for both, a command could not take both, and a slug
 * would be read as a directory. `project-dir-option.spec.ts` checks every command for this.
 */
export const PROJECT_DIR_FLAG = '--dir';

/**
 * `--console-project` of `vendure console link`, the spelling of 3.x, which Vendure Console prints
 * in the command it gives a person to run. It is a hidden alias of `--project` on that command only,
 * and no input field, so the manifest does not have it. The guard test permits no other alias.
 */
const CONSOLE_PROJECT_ALIAS = { command: 'console link', flag: '--console-project', field: 'consoleProject' };

/** What the CLI says when `--project` is given to a command that takes `--dir`, as `dev` did in 3.x. */
const PROJECT_FLAG_ADVICE =
    '--project is reserved for a Vendure Cloud or Console project. ' +
    `Use ${PROJECT_DIR_FLAG} <dir> to select the directory of the Vendure project.`;

/**
 * Commander's error text, with the advice to use `--dir` when it refuses `--project` on a command
 * that has `--dir`. Any other text is returned as it is.
 */
export function explainProjectFlag(command: Command, text: string): string {
    const refused = /^(?:error: )?unknown option '--project(?:=[^]*)?'/.exec(text);
    if (!refused || !command.options.some(option => option.long === PROJECT_DIR_FLAG)) {
        return text;
    }
    return `${refused[0]}. ${PROJECT_FLAG_ADVICE}${text.endsWith('\n') ? '\n' : ''}`;
}

/**
 * Why a `project`, or the `consoleProject` of earlier versions, in the input document of a command
 * of the CLI is refused, or undefined. The
 * schemas drop a field they do not know, so the command would run in another project than the one
 * the caller named.
 */
export function misplacedProjectInput(
    command: ManifestCommand,
    input: Record<string, unknown>,
): string | undefined {
    const fields = propertiesOf(command);
    const name = command.path.join(' ');
    if ('project' in input && 'dir' in fields && !('project' in fields)) {
        return (
            `"project" is not an input of "${name}". It is reserved for a Vendure Cloud or Console project. ` +
            'Use the input "dir" to select the directory of the Vendure project.'
        );
    }
    if (hasConsoleProjectAlias(command) && CONSOLE_PROJECT_ALIAS.field in input) {
        return `"${CONSOLE_PROJECT_ALIAS.field}" is not an input of "${name}". Use the input "project" to name the Console Project.`;
    }
    return undefined;
}

/**
 * The `project` that `--console-project` of `vendure console link` gives, or why it is refused:
 * `--project` on the same command line has another value.
 */
export function readConsoleProjectAlias(
    manifestCommand: ManifestCommand,
    command: Command,
): { project?: string; refused?: string } {
    if (!hasConsoleProjectAlias(manifestCommand)) {
        return {};
    }
    const { project, [CONSOLE_PROJECT_ALIAS.field]: alias } = command.opts<Record<string, string>>();
    if (alias !== undefined && project !== undefined && alias !== project) {
        return {
            refused: `${CONSOLE_PROJECT_ALIAS.flag} is another name of --project, and the two have different values. Pass only --project.`,
        };
    }
    return alias === undefined ? {} : { project: alias };
}

function hasConsoleProjectAlias(command: ManifestCommand): boolean {
    return command.path.join(' ') === CONSOLE_PROJECT_ALIAS.command;
}

/**
 * The command-line arguments that pass a `dir` given as input, so a process started with the
 * input on stdin, such as a Developer MCP tool call, loads the plugins of the same project. Empty
 * without a `dir`. Every command with a `dir` input has the `--dir` option. For a plugin
 * command it selects no project, and only repeats the value of the input.
 */
export function projectArgs(input: Record<string, unknown>): string[] {
    return typeof input.dir === 'string' && input.dir.trim() ? [PROJECT_DIR_FLAG, input.dir] : [];
}

/** The positional arguments of a manifest command, as Commander reads them. */
export function commandArguments(command: ManifestCommand): Array<{ syntax: string; description?: string }> {
    return (command.cli.positional ?? []).map(field => ({
        syntax: `[${kebab(field)}]`,
        description: descriptionOf(propertiesOf(command)[field]),
    }));
}

/**
 * Every option of a manifest command: its input fields, and the ones the host adds. The full
 * command line and the parse before the plugins load both use it, so they read the same options.
 */
export function commandOptions(command: ManifestCommand): Option[] {
    // A positional field is also a flag, so that a fix or a need can always name it as one.
    const fields = Object.entries(propertiesOf(command)).flatMap(([field, schema]) =>
        fieldOptions(command, field, schema),
    );
    return [
        ...fields,
        ...(hasConsoleProjectAlias(command)
            ? [new Option(`${CONSOLE_PROJECT_ALIAS.flag} <id|slug>`).hideHelp()]
            : []),
        new Option('--json', 'Write one JSON document to stdout, and events to stderr'),
        new Option('--input <json|->', 'Pass the whole input as a JSON document'),
        // Only `json`, and `text` for the output a person reads, mean something. Any other value is
        // refused rather than ignored, so `vendure schema --format sdl` does not quietly write the
        // default format.
        new Option('--format <type>', 'Alias for --json when set to "json"')
            .choices(['json', 'text'])
            .hideHelp(),
    ];
}

function fieldOptions(command: ManifestCommand, field: string, schema: JsonSchema): Option[] {
    const flag = `--${kebab(field)}`;
    const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    const short = command.cli.flags?.[field]?.short;
    const { value, negatable } = flagValueSyntax(command, field, schema, kebab(field));
    const option = new Option((short ? `${short}, ` : '') + flag + value, descriptionOf(schema) ?? '');
    if (type === 'number' || type === 'integer') {
        option.argParser(raw => Number(raw));
    }
    if (Array.isArray(schema.enum) && type === 'string') {
        option.choices(schema.enum as string[]);
    }
    // `--no-<flag>` sets the field to false. Defined after `--<flag>`, it leaves the value
    // undefined when neither is given, so the command's own default applies, for example
    // a `wait` field that is true for people and false under `vendure mcp`.
    return negatable ? [option, new Option(`--no-${kebab(field)}`, `Sets ${flag} to false`)] : [option];
}

function propertiesOf(command: ManifestCommand): Record<string, JsonSchema> {
    return (command.input.properties ?? {}) as Record<string, JsonSchema>;
}

function descriptionOf(schema: JsonSchema | undefined): string | undefined {
    return typeof schema?.description === 'string' ? schema.description : undefined;
}
