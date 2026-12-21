import { z } from 'zod';

const scope = z.enum(['global', 'project']);

const listedPlugin = z.object({
    packageName: z.string(),
    scope: scope.describe('The list the package was found through: this machine, or this project'),
    status: z.enum(['enabled', 'not-enabled', 'failed']),
    reason: z.string().optional().describe('Why the package failed'),
    entryPath: z.string().optional().describe('The CLI plugin entry file of the package'),
    manifestPath: z.string().optional().describe('The command manifest of the package'),
    manifestCommands: z
        .array(z.string())
        .optional()
        .describe('The first word of each command the package declares'),
    manifestReason: z.string().optional().describe('Why the commands of an enabled package are not loaded'),
});

/** `vendure plugins`: the CLI plugins of this project and this machine. */
export const list = {
    input: z.object({}),
    output: z.object({ plugins: z.array(listedPlugin) }),
};

const change = {
    input: z.object({
        packageName: z.string().min(1).describe('The npm package of the CLI plugin, such as @vendure/cloud'),
        global: z
            .boolean()
            .optional()
            .describe('Change the list of this machine rather than the list of the project'),
    }),
    output: z.object({
        packageName: z.string(),
        scope: scope.describe('The list that was changed'),
        enabled: z.boolean().describe('Whether the package is in that list now'),
        file: z.string().describe('The file the list is kept in, which was written'),
    }),
};

/** `vendure plugins add`. */
export const add = change;

/** `vendure plugins remove`. */
export const remove = change;
