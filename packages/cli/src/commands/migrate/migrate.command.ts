import { defineCommand } from '@vendure/common/lib/command';

import { migrateMenuErrors } from './migrate.errors.js';

/**
 * `vendure migrate` without a command: a menu of the migration commands for a person at the
 * terminal. A caller that cannot be asked runs the command it wants, so it is not an MCP tool.
 */
export const migrateDefinition = defineCommand({
    path: ['migrate'],
    description: 'Generate, run or revert a database migration',
    keywords: ['database', 'schema', 'typeorm'],
    behavior: 'mutating',
    requires: { project: true, projectInput: true },
    expose: { mcp: false },
    schemas: () => import('./migrate.schema.js'),
    errors: [migrateMenuErrors.noCommand],
    cli: { flags: { config: { placeholder: 'path' } } },
    examples: ['vendure migrate', 'vendure migrate --config ./src/vendure-config.ts'],
    run: () => import('./migrate.run.js'),
    render: () => import('./migrate.render.js'),
});
