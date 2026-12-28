import { z } from 'zod';

import { projectField } from '../../shared/project-field.js';

const target = z.enum(['all', 'server', 'worker', 'dashboard']);

export const input = z.object({
    project: projectField,
    target: target.default('all').describe('What to build: all, server, worker or dashboard'),
    tsconfig: z
        .string()
        .optional()
        .describe(
            'The server TypeScript config file, also used by the worker unless --worker-tsconfig is set (default: the first of tsconfig.server.json, tsconfig.build.json and tsconfig.json that exists)',
        ),
    workerTsconfig: z
        .string()
        .optional()
        .describe(
            'The worker TypeScript config file (default: --tsconfig, or the first of tsconfig.worker.json, tsconfig.build.json and tsconfig.json that exists)',
        ),
    viteConfig: z
        .string()
        .optional()
        .describe('The Vite config file the Dashboard build uses (default: Vite config discovery)'),
    clean: z.boolean().default(false).describe('Delete the build output directories before building'),
    progress: z
        .boolean()
        .default(true)
        .describe('Draw the progress of the builds in place. Only a person at a terminal sees it'),
    verbose: z.boolean().default(false).describe('Show the full output of the build tools'),
    watch: z.boolean().default(false).describe('Watch the source files and rebuild when they change'),
});

export const output = z.object({
    target,
    processExitCode: z.number().describe('The exit code of the build tool that decided the result, or 0'),
    stopped: z.boolean().describe('The run was stopped, such as a watch build stopped with Ctrl+C'),
});

/** The output of the build tools, and the status lines, as they come. */
export const events = z.object({
    type: z.literal('output'),
    stream: z.enum(['stdout', 'stderr']),
    text: z.string().describe('Output of a build tool, or a status line. It can hold ANSI colour codes'),
});
