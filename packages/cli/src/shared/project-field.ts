import { z } from 'zod';

/**
 * The `project` input of a command that works on a Vendure project found from the working
 * directory. The host runs the command in the project it names, so the command reads
 * `ctx.cwd` as it does without the option.
 */
export const projectField = z
    .string()
    .optional()
    .describe(
        'The directory of the Vendure project, for a monorepo with several. Defaults to the project at the current directory',
    );

/**
 * The path inputs of a command with `requires.projectInput` that the caller gives relative to the
 * directory the CLI was started in, not to the project the command runs in.
 */
export const INVOCATION_PATH_FIELDS = ['config', 'out', 'decisions', 'compare'] as const;
