import { defineCommand } from '@vendure/common/lib/command';

import { pluginsErrors } from './plugins.errors.js';

/**
 * The commands that enable and disable CLI plugins. They are how a person disables a plugin that
 * breaks the CLI, so no plugin may declare or extend them, and they need no project: outside one,
 * they work on the list of this machine.
 */
export const pluginsDefinitions = [
    defineCommand({
        path: ['plugins'],
        description: 'List the CLI plugins of this project and this machine',
        keywords: ['extensions', 'packages', 'enable', 'disable'],
        behavior: 'readonly',
        schemas: async () => (await import('./plugins.schema.js')).list,
        examples: ['vendure plugins', 'vendure plugins --json'],
        run: () => import('./plugins-list.run.js'),
        render: () => import('./plugins.render.js'),
    }),
    defineCommand({
        path: ['plugins', 'add'],
        description: 'Enable a CLI plugin for this project, or with --global for this machine',
        behavior: 'mutating',
        schemas: async () => (await import('./plugins.schema.js')).add,
        errors: [pluginsErrors.noProjectPackageJson, pluginsErrors.cannotEnable],
        cli: { positional: ['packageName'], flags: { global: { short: '-g' } } },
        examples: ['vendure plugins add @vendure/cloud', 'vendure plugins add --global @vendure/cloud'],
        run: () => import('./plugins-add.run.js'),
        render: () => import('./plugins.render.js'),
    }),
    defineCommand({
        path: ['plugins', 'remove'],
        description: 'Disable a CLI plugin for this project, or with --global for this machine',
        behavior: 'mutating',
        schemas: async () => (await import('./plugins.schema.js')).remove,
        errors: [
            pluginsErrors.noProjectPackageJson,
            pluginsErrors.enabledByEnvironment,
            pluginsErrors.notEnabled,
        ],
        cli: { positional: ['packageName'], flags: { global: { short: '-g' } } },
        examples: ['vendure plugins remove @vendure/cloud', 'vendure plugins remove --global @vendure/cloud'],
        run: () => import('./plugins-remove.run.js'),
        render: () => import('./plugins.render.js'),
    }),
];
