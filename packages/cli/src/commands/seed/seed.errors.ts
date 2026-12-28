import { CommandFix, defineError } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../shared/config-resolver.errors.js';

const listPresetsFix: CommandFix = {
    path: ['seed'],
    input: {},
    description: 'List the presets and their options',
};

/**
 * The errors `applyPreset()`, `seedRegions()` and `seedPack()` of `@vendure/core` throw, by code. Core builds the
 * message, so the details carry it.
 */
export const presetUnknown = defineError<{ message: string; name: string; available: string[] }>({
    code: 'core.preset-unknown',
    exit: 1,
    message: ({ message }) => message,
    fix: () => [listPresetsFix],
});

export const presetInvalidOption = defineError<{
    message: string;
    preset: string;
    option: string;
    reason: string;
}>({
    code: 'core.preset-invalid-option',
    exit: 1,
    message: ({ message }) => message,
    fix: () => [listPresetsFix],
});

export const presetDatabaseNotEmpty = defineError<{ message: string; appliedPreset?: string }>({
    code: 'core.preset-database-not-empty',
    exit: 1,
    message: ({ message }) => message,
});

export const seedPackInvalid = defineError<{ message: string; source: string; reason: string }>({
    code: 'core.seed-pack-invalid',
    exit: 1,
    message: ({ message }) => message,
});

export const seedAnswerInvalid = defineError<{
    message: string;
    pack: string;
    answer: string;
    reason: string;
}>({
    code: 'core.seed-answer-invalid',
    exit: 1,
    message: ({ message }) => message,
});

export const seedRegionsInvalid = defineError<{ message: string; reason: string }>({
    code: 'core.seed-regions-invalid',
    exit: 1,
    message: ({ message }) => message,
});

export const seedAlreadySeeded = defineError<{ message: string; part: string; name: string }>({
    code: 'core.seed-already-seeded',
    exit: 1,
    message: ({ message }) => message,
});

export const seedPartUnfinished = defineError<{ message: string; part: string; unfinished: string }>({
    code: 'core.seed-part-unfinished',
    exit: 1,
    message: ({ message }) => message,
});

export const seedShopNotEmpty = defineError<{ message: string; part: string; reason: string }>({
    code: 'core.seed-shop-not-empty',
    exit: 1,
    message: ({ message }) => message,
});

export const seedAfterCommitFailed = defineError<{ message: string; part: string; pack: string }>({
    code: 'core.seed-after-commit-failed',
    exit: 1,
    message: ({ message }) => message,
});

export const seedErrorsByCode = {
    [presetUnknown.code]: presetUnknown,
    [presetInvalidOption.code]: presetInvalidOption,
    [presetDatabaseNotEmpty.code]: presetDatabaseNotEmpty,
    [seedPackInvalid.code]: seedPackInvalid,
    [seedAnswerInvalid.code]: seedAnswerInvalid,
    [seedRegionsInvalid.code]: seedRegionsInvalid,
    [seedAlreadySeeded.code]: seedAlreadySeeded,
    [seedPartUnfinished.code]: seedPartUnfinished,
    [seedShopNotEmpty.code]: seedShopNotEmpty,
    [seedAfterCommitFailed.code]: seedAfterCommitFailed,
};

export const seedConflictingOptions = defineError<{ message: string }>({
    code: 'seed.conflicting-options',
    exit: 1,
    message: ({ message }) => message,
});

export const seedCoreUnsupported = defineError<{ version: string }>({
    code: 'seed.core-unsupported',
    exit: 1,
    message: ({ version }) =>
        `The project's @vendure/core (${version}) has no base-data presets. They need Vendure 4 or later.`,
});

export const seedConfigUnreadable = defineError<{ message: string }>({
    code: 'seed.config-unreadable',
    exit: 1,
    message: ({ message }) => `Could not load the Vendure config of the project: ${message}`,
});

export const seedDatabaseUnreadable = defineError<{ message: string }>({
    code: 'seed.database-unreadable',
    exit: 1,
    message: ({ message }) => `Could not read the seed state of the database: ${message}`,
    fix: () => [
        {
            path: ['migrate', 'run'],
            input: {},
            description: 'Run the migrations, so the database has its tables',
        },
    ],
});

export const seedTablesMissing = defineError<{ tables: string[] }>({
    code: 'seed.tables-missing',
    exit: 1,
    message: ({ tables }) =>
        `The database has no table for ${tables.length === 1 ? 'an entity' : 'some entities'} of the config: ${tables.join(', ')}. ` +
        'A plugin was probably added without a migration. Nothing was seeded.',
    fix: () => [
        {
            path: ['migrate', 'generate'],
            input: { name: 'add-plugin-tables' },
            description: 'Generate a migration for the missing tables, unless the project already has one',
        },
        { path: ['migrate', 'run'], input: {}, description: 'Run the migrations, then seed again' },
    ],
});

export const seedCreateRecordInvalid = defineError<{ field?: string; message: string }>({
    code: 'seed.create-record-invalid',
    exit: 1,
    message: ({ message }) => `.vendure/create.json is not valid: ${message}`,
});

export const seedFailed = defineError<{ message: string }>({
    code: 'seed.failed',
    exit: 1,
    message: ({ message }) => `Seeding failed: ${message}`,
});

export const allSeedErrors = [
    ...Object.values(seedErrorsByCode),
    seedConflictingOptions,
    seedCoreUnsupported,
    seedConfigUnreadable,
    configResolverFailed,
    seedDatabaseUnreadable,
    seedTablesMissing,
    seedCreateRecordInvalid,
    seedFailed,
];
