import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../shared/config-resolver.errors.js';

import { schemaErrors } from './schema.errors.js';

/**
 * `vendure schema`. It needs no project at the working directory, because `--project` or the
 * project of `--config` can select one in a monorepo, so the run finds the project itself.
 */
export const schemaDefinition = defineCommand({
    path: ['schema'],
    description: 'Generate a schema file from your GraphQL APIs',
    keywords: ['graphql', 'sdl', 'introspection', 'codegen'],
    behavior: 'mutating',
    schemas: () => import('./schema.schema.js'),
    errors: [
        schemaErrors.noProject,
        schemaErrors.projectInvalid,
        schemaErrors.configUnreadable,
        configResolverFailed,
        schemaErrors.generateFailed,
    ],
    cli: {
        flags: {
            api: { short: '-a' },
            dir: { short: '-d', placeholder: 'dir' },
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
