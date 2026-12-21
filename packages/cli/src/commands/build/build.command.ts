import { defineCommand } from '@vendure/common/lib/command';

import { buildErrors } from './build.errors.js';

/** `vendure build`. With `--watch` it rebuilds until it is stopped. */
export const buildDefinition = defineCommand({
    path: ['build'],
    description: 'Build a Vendure project',
    keywords: ['compile', 'tsc', 'vite', 'dashboard', 'production'],
    behavior: 'mutating',
    requires: { project: true, projectInput: true },
    schemas: () => import('./build.schema.js'),
    errors: [buildErrors.startFailed, buildErrors.watchNotATool],
    cli: {
        positional: ['target'],
        flags: {
            tsconfig: { placeholder: 'path' },
            workerTsconfig: { placeholder: 'path' },
            viteConfig: { placeholder: 'path' },
        },
    },
    examples: [
        'vendure build',
        'vendure build server --tsconfig ./tsconfig.server.json',
        'vendure build all --clean',
        'vendure build all --watch',
    ],
    run: () => import('./build.run.js'),
    render: () => import('./build.render.js'),
});
