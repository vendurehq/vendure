import { defineCommand } from '@vendure/common/lib/command';

import { emailCliErrors } from './errors';

/*
 * The declarations of the `vendure email` commands. They are plain data: declaring them loads no
 * schema library and no implementation, and imports nothing from @vendure/cli. The build writes
 * them to `lib/vendure-commands.json`, which package.json lists as `vendure.commandManifest`.
 *
 * Enable them by adding "@vendure/email" to `vendure.cli.plugins` in the project's package.json.
 */

const devApiErrors = [emailCliErrors.unreachable, emailCliErrors.notDevApi];
const emailFlags = {
    language: { short: '-l' },
    store: { short: '-s' },
    arg: { short: '-a', placeholder: 'key=value' },
};

export const commands = [
    defineCommand({
        path: ['email', 'list'],
        description: 'List the configured email types and where their sample data comes from',
        behavior: 'readonly',
        schemas: () => import('./schemas.js').then(m => m.list),
        errors: devApiErrors,
        examples: ['vendure email list'],
        run: () => import('./run.js').then(m => ({ run: m.list })),
        render: () => import('./format.js').then(m => ({ render: m.renderList })),
    }),
    defineCommand({
        path: ['email', 'render'],
        description:
            'Render an email from sample data without sending it. Writes the HTML and text to files and returns their paths',
        keywords: ['preview', 'template'],
        behavior: 'readonly',
        schemas: () => import('./schemas.js').then(m => m.render),
        cli: {
            positional: ['type'],
            flags: { ...emailFlags, out: { short: '-o' }, preview: { short: '-p' } },
        },
        errors: [...devApiErrors, emailCliErrors.failed],
        examples: [
            'vendure email render order-confirmation',
            'vendure email render order-confirmation --arg order=ABC123 --language de --preview',
        ],
        run: () => import('./run.js').then(m => ({ run: m.render })),
        render: () => import('./format.js').then(m => ({ render: m.renderRender })),
    }),
    defineCommand({
        path: ['email', 'send'],
        description:
            'Send an email built from sample data through the real pipeline (filters, loadData, job queue, worker, transport) and wait for it in the outbox',
        behavior: 'mutating',
        schemas: () => import('./schemas.js').then(m => m.send),
        cli: { positional: ['type'], flags: { ...emailFlags, wait: { short: '-w' } } },
        errors: [...devApiErrors, emailCliErrors.failed],
        examples: ['vendure email send password-reset --arg email=jo@example.com --to me@example.com'],
        run: () => import('./run.js').then(m => ({ run: m.send })),
        render: () => import('./format.js').then(m => ({ render: m.renderSend })),
    }),
    defineCommand({
        path: ['email', 'outbox'],
        description:
            'List emails the server tried to send in dev mode, newest first. Use --wait to wait for an email caused by an action you just took',
        behavior: 'readonly',
        schemas: () => import('./schemas.js').then(m => m.outbox),
        cli: { flags: { type: { short: '-t' }, wait: { short: '-w' } } },
        errors: [...devApiErrors, emailCliErrors.failed, emailCliErrors.notArrived],
        examples: ['vendure email outbox --since 5m', 'vendure email outbox --to jo@example.com --wait 10'],
        run: () => import('./run.js').then(m => ({ run: m.outbox })),
        render: () => import('./format.js').then(m => ({ render: m.renderOutbox })),
    }),
    defineCommand({
        path: ['email', 'check'],
        description:
            'Render every email type from sample data, in each given language, and fail if any template errors',
        behavior: 'readonly',
        schemas: () => import('./schemas.js').then(m => m.check),
        cli: { flags: { language: { short: '-l' }, store: { short: '-s' }, type: { short: '-t' } } },
        errors: devApiErrors,
        examples: ['vendure email check', 'vendure email check --language en,de'],
        run: () => import('./run.js').then(m => ({ run: m.check })),
        render: () => import('./format.js').then(m => ({ render: m.renderCheck })),
    }),
    defineCommand({
        path: ['email', 'eject'],
        description:
            "Copy an email of @vendure/email or of a plugin package into the project (src/email/<type>/) to edit it. The definition keeps the package's logic for everything but the template",
        behavior: 'mutating',
        schemas: () => import('./schemas.js').then(m => m.eject),
        cli: { positional: ['type'] },
        errors: [emailCliErrors.ejectFailed],
        examples: ['vendure email eject order-shipped'],
        run: () => import('./run.js').then(m => ({ run: m.eject })),
        render: () => import('./format.js').then(m => ({ render: m.renderEject })),
    }),
];
