import { z } from 'zod';

// `project` is a Cloud project, and `dir` and `config` are not those of a Vendure project either.
export const input = z.object({
    project: z.string().optional().describe('The slug or id of the Cloud project'),
    dir: z.string().optional().describe('The directory to upload'),
    config: z.string().optional().describe('The name of the Cloud config'),
});

export const output = z.object({
    project: z.string().optional(),
    dir: z.string().optional(),
    config: z.string().optional(),
});
