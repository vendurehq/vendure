import { defineError } from '@vendure/common/lib/command';

/** Part of the upgrade has not run, so the v3 tables cannot be removed yet. */
export const finishNotReady = defineError({
    code: 'migrate.upgrade-finish-not-ready',
    exit: 1,
    message: () =>
        'Part of the upgrade has not run yet. Run the upgrade migrations, and check them with ' +
        '"vendure migrate upgrade verify", before the v3 tables are removed.',
    fix: () => [{ description: 'Check the upgrade', path: ['migrate', 'upgrade', 'verify'], input: {} }],
});

/** The finish migration was written, but the `migrations` patterns of the config do not load it. */
export const finishMigrationNotLoaded = defineError<{ file: string }>({
    code: 'migrate.upgrade-finish-not-loaded',
    exit: 1,
    message: ({ file }) =>
        `The finish migration ${file} did not run: the migrations patterns of the config do not load it. ` +
        'If they point at compiled output, build the project, then run "vendure migrate upgrade finish" again. ' +
        'It runs this migration, and writes no other.',
});

/** Running the finish migration failed. */
export const finishFailed = defineError<{ message: string }>({
    code: 'migrate.upgrade-finish-failed',
    exit: 1,
    message: ({ message }) => `Removing the v3 tables failed: ${message}`,
});
