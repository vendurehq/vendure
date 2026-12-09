import { defineError } from '@vendure/common/lib/command';

/** The Vendure config of the project could not be found or loaded. */
export const configUnreadable = defineError<{ message: string }>({
    code: 'superadmin.config-unreadable',
    exit: 1,
    message: ({ message }) => `Could not load the Vendure config of the project: ${message}`,
});

export const coreUnsupported = defineError<{ version: string }>({
    code: 'superadmin.core-unsupported',
    exit: 1,
    message: ({ version }) =>
        `The project's @vendure/core (${version}) cannot restore SuperAdmin access. It needs Vendure 4 or later.`,
});

export const passwordInvalid = defineError<{ message: string }>({
    code: 'superadmin.password-invalid',
    exit: 1,
    message: ({ message }) => `The password was rejected by the password validation strategy: ${message}`,
});

export const notAnAdministrator = defineError<{ identifier: string }>({
    code: 'superadmin.not-an-administrator',
    exit: 1,
    message: ({ identifier }) =>
        `The user "${identifier}" is not an administrator. It belongs to a customer or an API key, so it was not changed.`,
});

export const restoreFailed = defineError<{ message: string }>({
    code: 'superadmin.restore-failed',
    exit: 1,
    message: ({ message }) => `Could not restore SuperAdmin access: ${message}`,
});
