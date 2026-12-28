import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../shared/config-resolver.errors.js';

import { schemaErrors } from './schema.errors.js';

/**
 * `vendure schema`. The host selects the project: `--project`, the project of `--config`, or the
 * project of the working directory.
 */
export const schemaDefinition = defineCommand({
    path: ['schema'],
    description: 'Generate a schema file from your GraphQL APIs',
    keywords: ['graphql', 'sdl', 'introspection', 'codegen'],
    behavior: 'mutating',
    requires: { project: true, projectInput: true },
    schemas: () => import('./schema.schema.js'),
    errors: [schemaErrors.configUnreadable, configResolverFailed, schemaErrors.generateFailed],
    cli: {
        flags: {
            api: { short: '-a' },
            out: { short: '-o', placeholder: 'dir' },
            fileName: { short: '-n', placeholder: 'name' },
            config: { placeholder: 'path' },
            project: { placeholder: 'dir' },
        },
        fields: { api: { choices: async () => ['admin', 'shop'] } },
    },
    examples: [
        'vendure schema --api admin',
        'vendure schema --api shop --schema-format json',
        'vendure schema --api admin --project apps/server',
    ],
    run: () => import('./schema.run.js'),
    render: () => import('./schema.render.js'),
});
