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

/**
 * An upgrade migration drops an id column and adds it again, which deletes its data, and the
 * `1-prepare` migration does not convert that column. The generator marked the statement.
 */
export const runIdColumnRecreated = defineError<{ statements: Array<{ file: string; statement: string }> }>({
    code: 'migrate.upgrade-run-id-column-recreated',
    exit: 1,
    message: ({ statements }) =>
        'These statements drop an id column and add it again, which deletes the data of the column. ' +
        'The upgrade does not convert the column itself, so nothing was run:\n' +
        statements.map(({ file, statement }) => `  ${file}:\n    ${statement}`).join('\n') +
        '\nTo keep the data, convert the column in a migration which runs before this one, and delete both ' +
        'statements. To run them as they are, delete the "VENDURE_UPGRADE_CHECK" comment above each. Then run ' +
        '"vendure migrate upgrade run" again. On MySQL and MariaDB, when a run stops in the schema migration, ' +
        'the next run generates it again with the comment, so delete it again.',
});
