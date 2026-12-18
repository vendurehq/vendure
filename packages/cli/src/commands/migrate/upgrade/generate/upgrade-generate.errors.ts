import { defineError } from '@vendure/common/lib/command';

/** Writing the upgrade migrations, or the checks before it, failed with an error. */
export const generateFailed = defineError<{ message: string }>({
    code: 'migrate.upgrade-generate-failed',
    exit: 1,
    message: ({ message }) => `Generating the upgrade migrations failed: ${message}`,
});

/**
 * Part of the upgrade has run, and the upgrade migrations that have not run are not in the
 * folder, so the rest of the upgrade cannot be generated or run.
 */
export const upgradeFilesMissing = defineError<{ outputDir: string }>({
    code: 'migrate.upgrade-files-missing',
    exit: 1,
    message: ({ outputDir }) =>
        'Part of the upgrade has run on this database, but the upgrade migrations which have not run are ' +
        `not in ${outputDir}. Restore them from where the upgrade was generated, or pass the folder with ` +
        '--output-dir. A migration of the upgrade is never generated again for a database on which the ' +
        'upgrade has started.',
});

/**
 * The upgrade migrations in the folder were written with another `rolling` decision than the
 * decisions file and `--rolling` give now.
 */
export const rollingMismatch = defineError<{ outputDir: string; written: boolean }>({
    code: 'migrate.upgrade-rolling-mismatch',
    exit: 1,
    message: ({ outputDir, written }) =>
        `The upgrade migrations in ${outputDir} were written ` +
        (written
            ? 'for a rolling upgrade, which keeps the v3 tables, but the decisions file or --rolling ask for an upgrade that removes them. '
            : 'for an upgrade that removes the v3 tables, but the decisions file or --rolling ask for a rolling upgrade, which keeps them. ') +
        'Set "rolling" as it was when they were written. If none of them has run, you can instead delete them ' +
        'and generate them again.',
});

/** The database has no Vendure tables, so there is nothing to upgrade. */
export const upgradeDatabaseEmpty = defineError<Record<string, never>>({
    code: 'migrate.upgrade-database-empty',
    exit: 1,
    message: () =>
        'The database has no Vendure tables, so there is nothing to upgrade. A new v4 database is set up ' +
        'with "vendure migrate generate" and "vendure migrate run".',
});
