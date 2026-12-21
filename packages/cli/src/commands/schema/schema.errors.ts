import { defineError } from '@vendure/common/lib/command';

export const schemaErrors = {
    /** Neither the working directory nor a flag names a Vendure project. */
    noProject: defineError<Record<string, never>>({
        code: 'schema.no-project',
        exit: 1,
        message: () =>
            '"schema" needs a Vendure project. Run it from a project directory, or select one with --project <dir>.',
    }),
    /** `--project` names no Vendure project, or several projects are found and none is selected. */
    projectInvalid: defineError<{ message: string }>({
        code: 'schema.project-invalid',
        exit: 1,
        message: ({ message }) => message,
    }),
    configUnreadable: defineError<{ message: string }>({
        code: 'schema.config-unreadable',
        exit: 1,
        message: ({ message }) => `Could not load the Vendure config of the project: ${message}`,
    }),
    generateFailed: defineError<{ message: string }>({
        code: 'schema.generate-failed',
        exit: 1,
        message: ({ message }) => `Could not generate the schema: ${message}`,
    }),
};
