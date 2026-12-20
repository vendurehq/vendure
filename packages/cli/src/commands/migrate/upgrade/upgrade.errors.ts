import { defineError } from '@vendure/common/lib/command';

/** The message of a thrown value, for the details of a coded error. */
export function errorMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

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

/**
 * A dependency of the project declares upgrade steps in its package.json that are not valid, or a
 * package.json is not valid JSON, so that its upgrade steps cannot be read.
 */
export const upgradeStepsInvalid = defineError<{ packageName: string; problems: string[]; file?: string }>({
    code: 'migrate.upgrade-steps-invalid',
    exit: 1,
    message: ({ packageName, problems, file }) =>
        file
            ? `The upgrade steps cannot be read:\n${problems.map(p => `  - ${p}`).join('\n')}`
            : `The upgrade steps that ${packageName} declares in "vendure.upgrade" of its package.json are not ` +
              `valid:\n${problems.map(p => `  - ${p}`).join('\n')}`,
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
