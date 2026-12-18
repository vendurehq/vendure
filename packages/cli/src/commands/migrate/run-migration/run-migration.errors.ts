import { defineError } from '@vendure/common/lib/command';

export const runFailed = defineError<{ message: string }>({
    code: 'migrate.run-failed',
    exit: 1,
    message: ({ message }) => `Running the migrations failed: ${message}`,
});

/**
 * The database has migrations recorded as applied, but the `migrations` patterns of the config
 * match no file. So no migration could be loaded, and none ran, pending or not.
 */
export const noMigrationsMatched = defineError<{ detail: string }>({
    code: 'migrate.no-migrations-matched',
    exit: 1,
    message: ({ detail }) => `No migration ran, because no migration file could be loaded. ${detail}`,
});
