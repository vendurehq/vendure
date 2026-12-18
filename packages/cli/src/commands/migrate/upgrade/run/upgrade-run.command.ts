import { defineCommand } from '@vendure/common/lib/command';

import { phaseNotImplemented } from '../upgrade.errors.js';

export const upgradeRunDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'run'],
    description:
        'Run the upgrade migrations that have not run yet, after consent that the database has a backup. Not implemented yet.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration'],
    behavior: 'destructive',
    requires: { project: true },
    // Not offered as an MCP tool until it is implemented
    expose: { mcp: false },
    schemas: () => import('./upgrade-run.schema.js'),
    errors: [phaseNotImplemented],
    examples: ['vendure migrate upgrade run'],
    run: () => import('./upgrade-run.run.js'),
});
