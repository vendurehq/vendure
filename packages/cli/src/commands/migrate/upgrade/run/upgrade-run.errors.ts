import { defineError } from '@vendure/common/lib/command';

/** An upgrade migration failed. The details say which, and how the next run continues. */
export const runFailed = defineError<{ migration: string | null; message: string; resume: string }>({
    code: 'migrate.upgrade-run-failed',
    exit: 1,
    message: ({ migration, message, resume }) =>
        `${migration ? `The upgrade migration ${migration}` : 'The upgrade'} failed: ${message}\n${resume}`,
    fix: () => [
        {
            description: 'Run the upgrade again once the cause is fixed',
            path: ['migrate', 'upgrade', 'run'],
            input: {},
        },
    ],
});

/** The upgrade migrations are in the folder, but the `migrations` patterns of the config do not load them. */
export const runMigrationsNotLoaded = defineError<{ files: string[] }>({
    code: 'migrate.upgrade-run-not-loaded',
    exit: 1,
    message: ({ files }) =>
        `These upgrade migrations did not run: the migrations patterns of the config do not load them:\n` +
        files.map(file => `  ${file}`).join('\n') +
        '\nIf the patterns point at compiled output, build the project, then run "vendure migrate upgrade run" again.',
});
