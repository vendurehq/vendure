import { defineCommand } from '@vendure/common/lib/command';

import { phaseNotImplemented } from '../upgrade.errors.js';

export const upgradeGenerateDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'generate'],
    description:
        'Generate the migrations that upgrade a v3 database to v4, split where the upgrade can resume, with the options of the decisions file. It writes migration files only. Not implemented yet.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration'],
    behavior: 'mutating',
    requires: { project: true },
    // Not offered as an MCP tool until it is implemented
    expose: { mcp: false },
    schemas: () => import('./upgrade-generate.schema.js'),
    errors: [phaseNotImplemented],
    examples: ['vendure migrate upgrade generate'],
    run: () => import('./upgrade-generate.run.js'),
});
