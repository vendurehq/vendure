import { defineCommand } from '@vendure/common/lib/command';

import { codemodErrors } from './codemod.errors.js';

/**
 * `vendure codemod`. It needs no project at the working directory: the path names the files to
 * rewrite, so transforming a project from outside it is a valid way to run it.
 */
export const codemodDefinition = defineCommand({
    path: ['codemod'],
    description: 'Run codemods to update your Vendure project code',
    keywords: ['migrate', 'upgrade', 'v4', 'rewrite', 'transform'],
    behavior: 'mutating',
    schemas: () => import('./codemod.schema.js'),
    errors: [codemodErrors.pathInvalid, codemodErrors.failed],
    cli: {
        positional: ['transform', 'path'],
        fields: {
            transform: {
                choices: async () => {
                    const { CODEMOD_NAMES } = await import('./codemods.js');
                    return [...CODEMOD_NAMES];
                },
            },
        },
    },
    examples: ['vendure codemod channels', 'vendure codemod dashboard-base-ui ./src/dashboard'],
    run: () => import('./codemod.run.js'),
    render: () => import('./codemod.render.js'),
});
