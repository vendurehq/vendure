import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../migrate.errors.js';

import { generateFailed } from './generate-migration.errors.js';

export const generateMigrationDefinition = defineCommand({
    path: ['migrate', 'generate'],
    description: 'Generate a database migration from the changes to your entities',
    keywords: ['database', 'schema', 'typeorm'],
    behavior: 'mutating',
    requires: { project: true, projectInput: true },
    schemas: () => import('./generate-migration.schema.js'),
    cli: { positional: ['name'] },
    errors: [configUnreadable, configResolverFailed, generateFailed],
    examples: [
        'vendure migrate generate add-reviews',
        'vendure migrate generate baseline --from-empty --out ./src/migrations',
    ],
    run: () => import('./generate-migration.run.js'),
    render: () => import('./generate-migration.render.js'),
});
