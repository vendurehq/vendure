import { z } from 'zod';

import { CODEMOD_NAMES } from './codemods.js';

export const input = z.object({
    transform: z
        .enum(CODEMOD_NAMES)
        .describe(
            'The codemod to run: channels (v4 Stores and Markets), dashboard-base-ui (Radix UI to Base UI) or role-assignments (v4 role assignments)',
        ),
    path: z
        .string()
        .optional()
        .describe('The directory of the files to transform. Defaults to the current directory'),
});

export const output = z.object({
    transform: z.enum(CODEMOD_NAMES),
    path: z.string().describe('The absolute path of the directory that was transformed'),
});
