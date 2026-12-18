import { defineError } from '@vendure/common/lib/command';

/** A phase of `vendure migrate upgrade` that this version of the CLI does not have yet. */
export const phaseNotImplemented = defineError<{ phase: string }>({
    code: 'migrate.upgrade-phase-not-implemented',
    exit: 1,
    message: ({ phase }) =>
        `"vendure migrate upgrade ${phase}" is not implemented in this version of the CLI yet. ` +
        'Follow the database migration guide of the v4 upgrade instead: ' +
        'https://docs.vendure.io/guides/developer-guide/migrating-from-v3/database-migration',
});

/** `--db-url` is not a URL of a database the upgrade supports. */
export const dbUrlInvalid = defineError<{ message: string }>({
    code: 'migrate.upgrade-db-url-invalid',
    exit: 1,
    message: ({ message }) => `The --db-url is not valid: ${message}`,
});

/** The decisions file, or the `vendure-v4-entities.json` it falls back to, is not valid. */
export const decisionsInvalid = defineError<{ file: string; problems: string[] }>({
    code: 'migrate.upgrade-decisions-invalid',
    exit: 1,
    message: ({ file, problems }) => `${file} is not valid:\n${problems.map(p => `  - ${p}`).join('\n')}`,
});

/** The database could not be opened or read. */
export const databaseUnreadable = defineError<{ message: string }>({
    code: 'migrate.upgrade-database-unreadable',
    exit: 1,
    message: ({ message }) => `Could not read the database: ${message}`,
});

/**
 * The phase calls the project's `@vendure/core`, and it is not v4: the project's packages have
 * not been upgraded yet.
 */
export const needsV4Packages = defineError<{ phase: string; version: string | undefined }>({
    code: 'migrate.upgrade-needs-v4-packages',
    exit: 1,
    message: ({ phase, version }) =>
        `"vendure migrate upgrade ${phase}" runs with the project's @vendure/core, which must be v4` +
        `${version ? `, and the project has ${version}` : ''}. Upgrade the project's Vendure packages to v4 first.`,
});
