import { defineCommand } from '@vendure/common/lib/command';

import { phaseNotImplemented } from '../upgrade.errors.js';

export const upgradeVerifyDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'verify'],
    description:
        'Check a database after the upgrade migrations ran: the schema, the data checks that v4 runs at startup, and the counts the preview predicted. Not implemented yet.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration'],
    behavior: 'readonly',
    requires: { project: true },
    // Not offered as an MCP tool until it is implemented
    expose: { mcp: false },
    schemas: () => import('./upgrade-verify.schema.js'),
    errors: [phaseNotImplemented],
    examples: ['vendure migrate upgrade verify'],
    run: () => import('./upgrade-verify.run.js'),
});
