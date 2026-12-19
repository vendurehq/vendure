import { defineError } from '@vendure/common/lib/command';

export const previewFailed = defineError<{ message: string }>({
    code: 'migrate.upgrade-preview-failed',
    exit: 1,
    message: ({ message }) => `Previewing the upgrade failed: ${message}`,
});

const PHASE_DESCRIPTIONS: Record<string, string> = {
    empty: 'empty',
    migrated: 'on v4 already',
};

/** The database is not a v3 database, so there is nothing to preview. */
export const previewNotV3 = defineError<{ phase: string }>({
    code: 'migrate.upgrade-preview-not-v3',
    exit: 1,
    message: ({ phase }) =>
        `The preview reads a v3 database before its upgrade, and this database is ${
            PHASE_DESCRIPTIONS[phase] ?? 'partly upgraded'
        }. Run "vendure migrate upgrade status" to see how far the upgrade has got.`,
    fix: () => [
        { description: 'Show the state of the upgrade', path: ['migrate', 'upgrade', 'status'], input: {} },
    ],
});

/** The file of `--compare` cannot be read, or holds no counts of a preview. */
export const compareInvalid = defineError<{ file: string; message: string }>({
    code: 'migrate.upgrade-preview-compare-invalid',
    exit: 1,
    message: ({ file, message }) => `The preview to compare with, ${file}, cannot be used: ${message}`,
});

/** The file of `--output` cannot be written. */
export const outputUnwritable = defineError<{ file: string; message: string }>({
    code: 'migrate.upgrade-preview-output-unwritable',
    exit: 1,
    message: ({ file, message }) => `The preview could not be written to ${file}: ${message}`,
});
