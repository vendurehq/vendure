import { defineError } from '@vendure/common/lib/command';

export const schemaErrors = {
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
