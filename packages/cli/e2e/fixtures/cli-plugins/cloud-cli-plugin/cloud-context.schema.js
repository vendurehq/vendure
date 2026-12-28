import { z } from 'zod';

// Here `project` is a Cloud project, not the directory of a Vendure project.
export const input = z.object({
    project: z.string().optional().describe('The slug or id of the Cloud project'),
    config: z.string().optional().describe('The name of the Cloud config'),
});

export const output = z.object({ project: z.string().optional(), config: z.string().optional() });
