import { defineError } from '@vendure/common/lib/command';

/** The Vendure config of the project could not be found or loaded. */
export const configUnreadable = defineError<{ message: string }>({
    code: 'migrate.config-unreadable',
    exit: 1,
    message: ({ message }) => `Could not load the Vendure config of the project: ${message}`,
});

/** The errors of `vendure migrate` itself, the menu of the migration commands. */
export const migrateMenuErrors = {
    /** No person can choose from the menu, so the caller names the command. */
    noCommand: defineError<{ commands: Array<{ path: string[]; description: string }> }>({
        code: 'migrate.no-command',
        exit: 1,
        message: () => 'Name the migration command to run, such as "vendure migrate run".',
        fix: ({ commands }) => commands.map(({ path, description }) => ({ path, input: {}, description })),
    }),
};
