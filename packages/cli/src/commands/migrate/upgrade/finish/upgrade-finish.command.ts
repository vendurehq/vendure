import { defineCommand } from '@vendure/common/lib/command';

import { phaseNotImplemented } from '../upgrade.errors.js';

export const upgradeFinishDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'finish'],
    description:
        'After a rolling deployment, once every v3 server has stopped: generate and run the removal of the v3 tables. Not implemented yet.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration'],
    behavior: 'destructive',
    requires: { project: true },
    // Not offered as an MCP tool until it is implemented
    expose: { mcp: false },
    schemas: () => import('./upgrade-finish.schema.js'),
    errors: [phaseNotImplemented],
    examples: ['vendure migrate upgrade finish'],
    run: () => import('./upgrade-finish.run.js'),
});
