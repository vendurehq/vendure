import { z } from 'zod';

import { projectField } from '../../../shared/project-field.js';

export const input = z.object({
    project: projectField,
    config: z.string().optional().describe('The path to a custom Vendure config file'),
});

export const output = z.object({
    reverted: z.boolean().describe('False when the database had applied no migration'),
    migration: z.string().nullable().optional().describe('The migration that was reverted'),
});
