import { z } from 'zod';

import { projectField } from '../../shared/project-field.js';

export const input = z.object({
    project: projectField,
    target: z
        .enum(['all', 'server', 'worker'])
        .default('all')
        .describe('What to start: all, server or worker'),
    serverEntry: z.string().optional().describe('The compiled server entry file (default: ./dist/index.js)'),
    workerEntry: z
        .string()
        .optional()
        .describe('The compiled worker entry file (default: ./dist/index-worker.js)'),
});

export const output = z.object({
    processExitCode: z
        .number()
        .describe(
            'The exit code the processes ended with, such as 130 after Ctrl+C. The CLI itself exits 0 for a stopped run, and 1 for one a process ended with an error',
        ),
    stopped: z.boolean().describe('The run was stopped, by Ctrl+C or a signal, rather than ending by itself'),
});

/** The output of the server and the worker, as it comes. */
export const events = z.object({
    type: z.literal('output'),
    stream: z.enum(['stdout', 'stderr']),
    text: z
        .string()
        .describe(
            'Output of a process, as it came. It can hold ANSI colour codes, because the processes run with FORCE_COLOR',
        ),
});
