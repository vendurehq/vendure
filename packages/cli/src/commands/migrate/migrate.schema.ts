import { z } from 'zod';

import { projectField } from '../../shared/project-field.js';

export const input = z.object({
    project: projectField,
    config: z.string().optional().describe('The path to a custom Vendure config file'),
});

export const output = z.object({
    command: z
        .array(z.string())
        .nullable()
        .describe('The path of the command the person chose, or null when they chose none'),
});
