import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../migrate.errors.js';

import { noMigrationsMatched, runFailed } from './run-migration.errors.js';

export const runMigrationDefinition = defineCommand({
    path: ['migrate', 'run'],
    description: 'Run the pending database migrations',
    keywords: ['database', 'apply', 'typeorm'],
    behavior: 'mutating',
    requires: { project: true, projectInput: true },
    schemas: () => import('./run-migration.schema.js'),
    errors: [configUnreadable, configResolverFailed, runFailed, noMigrationsMatched],
    examples: ['vendure migrate run', 'vendure migrate run --config ./src/vendure-config.ts'],
    run: () => import('./run-migration.run.js'),
    render: () => import('./run-migration.render.js'),
});
