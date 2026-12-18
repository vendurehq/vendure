import { defineCommand } from '@vendure/common/lib/command';

import { phaseNotImplemented } from '../upgrade.errors.js';

export const upgradeRehearseDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'rehearse'],
    description:
        'Rehearse the upgrade on a copy of the database: generate, run and verify there, and time the order pricing backfill. Not implemented yet.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration'],
    behavior: 'mutating',
    requires: { project: true },
    // Not offered as an MCP tool until it is implemented
    expose: { mcp: false },
    schemas: () => import('./upgrade-rehearse.schema.js'),
    errors: [phaseNotImplemented],
    examples: ['vendure migrate upgrade rehearse'],
    run: () => import('./upgrade-rehearse.run.js'),
});
