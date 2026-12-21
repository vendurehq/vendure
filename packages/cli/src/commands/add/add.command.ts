import { defineCommand } from '@vendure/common/lib/command';

import { addMenuErrors } from './add.errors.js';

/**
 * `vendure add` without a command: a menu of the `vendure add` commands for a person at the
 * terminal. A caller that cannot be asked runs the command it wants, so it is not an MCP tool.
 */
export const addDefinition = defineCommand({
    path: ['add'],
    description: 'Add a feature to your Vendure project',
    keywords: ['scaffold', 'generate', 'plugin', 'entity', 'service'],
    behavior: 'mutating',
    requires: { project: true },
    expose: { mcp: false },
    schemas: () => import('./add.schema.js'),
    errors: [addMenuErrors.noCommand],
    cli: { flags: { config: { placeholder: 'path' } } },
    examples: ['vendure add', 'vendure add --config ./src/vendure-config.ts'],
    run: () => import('./add.run.js'),
    render: () => import('./add.render.js'),
});
