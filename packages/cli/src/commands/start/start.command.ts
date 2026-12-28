import { defineCommand } from '@vendure/common/lib/command';

import { startErrors } from './start.errors.js';

/**
 * `vendure start`, the run of a built project's server and worker. It runs until it is stopped, so
 * it is a `service`: it is not an MCP tool.
 */
export const startDefinition = defineCommand({
    path: ['start'],
    description: 'Start a built Vendure project',
    keywords: ['server', 'worker', 'production', 'run'],
    behavior: 'service',
    requires: { project: true, projectInput: true },
    schemas: () => import('./start.schema.js'),
    errors: [startErrors.startFailed],
    cli: { positional: ['target'] },
    examples: [
        'vendure start',
        'vendure start server',
        'vendure start all --server-entry ./build/server.js --worker-entry ./build/worker.js',
    ],
    run: () => import('./start.run.js'),
});
