import type { JsonSchema } from '@vendure/common/lib/command';
import { flagValueSyntax, ManifestCommand } from '@vendure/common/lib/command/manifest';
import type { Command } from 'commander';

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
 * Why a `project` in the input document of a command of the CLI is refused, or undefined. The
 * schemas drop a field they do not know, so the command would run in another project than the one
 * the caller named.
 */
export function misplacedProjectInput(
    command: ManifestCommand,
    input: Record<string, unknown>,
): string | undefined {
    const fields = (command.input.properties ?? {}) as Record<string, JsonSchema>;
    return 'project' in input && 'dir' in fields && !('project' in fields)
        ? `"project" is not an input of "${command.path.join(' ')}". ${PROJECT_FLAG_ADVICE}`
        : undefined;
}

/** The flags the host adds to every manifest command. */
export const HOST_FLAGS = {
    json: '--json',
    input: '--input <json|->',
    format: '--format <type>',
} as const;

/** The flags of an input field as Commander reads them, and whether it also has `--no-<field>`. */
export function fieldFlags(
    command: ManifestCommand,
    field: string,
    schema: JsonSchema,
): { flags: string; negatable: boolean } {
    const short = command.cli.flags?.[field]?.short;
    const { value, negatable } = flagValueSyntax(command, field, schema, kebab(field));
    return { flags: `${short ? `${short}, ` : ''}--${kebab(field)}${value}`, negatable };
}
