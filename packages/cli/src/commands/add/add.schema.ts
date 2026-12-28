import { z } from 'zod';

export const input = z.object({
    config: z
        .string()
        .optional()
        .describe('The path to a custom Vendure config file, for a new plugin to be added to'),
});

export const output = z.object({
    command: z
        .array(z.string())
        .nullable()
        .describe('The path of the command the person chose, or null when they chose none'),
});
