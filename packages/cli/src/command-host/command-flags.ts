import type { JsonSchema } from '@vendure/common/lib/command';
import { flagValueSyntax, ManifestCommand } from '@vendure/common/lib/command/manifest';

import { kebab } from './naming.js';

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
