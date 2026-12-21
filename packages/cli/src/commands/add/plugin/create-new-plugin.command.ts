import { defineCommand } from '@vendure/common/lib/command';

import { hostErrors } from '../../../command-host/host-errors.js';
import { fileExists } from '../add.errors.js';

import {
    extensionNotFound,
    pluginListNotEditable,
    vendureConfigNotFound,
} from './create-new-plugin.errors.js';

export const addPluginDefinition = defineCommand({
    path: ['add', 'plugin'],
    description: 'Create a new Vendure plugin and add it to the Vendure config',
    keywords: ['scaffold', 'module', 'extension'],
    behavior: 'mutating',
    requires: { project: true },
    schemas: () => import('./create-new-plugin.schema.js'),
    cli: { positional: ['name'], fields: { out: { prompt: true } } },
    errors: [
        fileExists,
        vendureConfigNotFound,
        pluginListNotEditable,
        extensionNotFound,
        hostErrors.cancelled,
    ],
    examples: [
        'vendure add plugin reviews',
        'vendure add plugin reviews --out ./src/plugins/reviews',
        'vendure add plugin reviews --extension erp',
    ],
    run: () => import('./create-new-plugin.run.js'),
    render: () => import('./create-new-plugin.render.js'),
});
