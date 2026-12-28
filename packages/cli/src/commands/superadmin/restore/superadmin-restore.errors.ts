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

export const passwordInvalid = defineError<{ message: string; generated: boolean }>({
    code: 'superadmin.password-invalid',
    exit: 1,
    message: ({ message, generated }) =>
        generated
            ? `The generated password was rejected by the password validation strategy: ${message}. ` +
              'Run the command again with a password that meets its rules.'
            : `The password was rejected by the password validation strategy: ${message}`,
});

export const restoreFailed = defineError<{ message: string }>({
    code: 'superadmin.restore-failed',
    exit: 1,
    message: ({ message }) => `Could not restore SuperAdmin access: ${message}`,
});
