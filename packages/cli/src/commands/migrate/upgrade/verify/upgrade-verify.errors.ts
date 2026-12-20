import { defineError } from '@vendure/common/lib/command';

const PHASE_DESCRIPTIONS: Record<string, string> = {
    empty: 'has no Vendure tables',
    v3: 'is on v3, and the upgrade has not started',
    prepared:
        'is on v3: only the upgrade steps of the plugins that come before the schema have run, and the ' +
        'other upgrade migrations have not been generated',
};

/** The database has not been upgraded, so there is nothing to verify. */
export const verifyNotUpgraded = defineError<{ phase: string }>({
    code: 'migrate.upgrade-verify-not-upgraded',
    exit: 1,
    message: ({ phase }) =>
        `The database ${PHASE_DESCRIPTIONS[phase] ?? 'has not been upgraded'}, so there is nothing to verify. ` +
        'Preview the upgrade first, then generate and run its migrations.',
    fix: () => [{ description: 'Preview the upgrade', path: ['migrate', 'upgrade', 'preview'], input: {} }],
});

/** The checks of the project's core failed with an error. */
export const verifyFailed = defineError<{ message: string }>({
    code: 'migrate.upgrade-verify-failed',
    exit: 1,
    message: ({ message }) => `Verifying the upgrade failed: ${message}`,
});
