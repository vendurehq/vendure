import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../shared/config-resolver.errors.js';

import {
    configUnreadable,
    coreUnsupported,
    notAnAdministrator,
    passwordInvalid,
    restoreFailed,
} from './superadmin-restore.errors.js';

// Not an MCP tool: it hands out full access to the store, so an agent must never run it on its own.
// Whoever runs it from a shell already has the server and its database.
export const superadminRestoreDefinition = defineCommand({
    path: ['superadmin', 'restore'],
    description: 'Give SuperAdmin access back when no administrator who could grant it can log in',
    keywords: ['superadmin', 'locked out', 'lockout', 'recover', 'reset password', 'administrator', 'access'],
    behavior: 'destructive',
    requires: { project: true },
    expose: { mcp: false },
    consents: {
        restoreSuperadmin:
            'Give the administrator SuperAdmin access and a new password, and end its sessions. ' +
            'Creates the administrator if no user has the identifier.',
    },
    schemas: () => import('./superadmin-restore.schema.js'),
    cli: {
        positional: ['identifier'],
        fields: { password: { prompt: true, secret: true } },
    },
    secretOutputs: ['generatedPassword'],
    errors: [
        configUnreadable,
        configResolverFailed,
        coreUnsupported,
        passwordInvalid,
        notAnAdministrator,
        restoreFailed,
    ],
    examples: [
        'vendure superadmin restore superadmin',
        'vendure superadmin restore ops@example.com',
        'vendure superadmin restore ops@example.com --input - < password.json',
    ],
    plan: () => import('./superadmin-restore.plan.js'),
    run: () => import('./superadmin-restore.run.js'),
    render: () => import('./superadmin-restore.render.js'),
});
