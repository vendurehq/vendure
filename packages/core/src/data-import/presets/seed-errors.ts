import type { Fix } from '@vendure/common/lib/command';
import { SEED_PART_LABELS, SeedPart } from '@vendure/common/lib/seed-sentinel';

/**
 * @description
 * The codes of a {@link SeedError}.
 *
 * - `core.preset-unknown`: no preset has the name. Details: `{name, available}`.
 * - `core.preset-invalid-option`: an option is missing, unknown or invalid. Details:
 *   `{preset, option, reason}`.
 * - `core.preset-database-not-empty`: the database already has setup data or a preset sentinel.
 *   Details: {@link PresetDatabaseNotEmptyDetails}.
 * - `core.seed-pack-invalid`: a seed pack could not be loaded, or is not valid. Details:
 *   `{source, reason}`.
 * - `core.seed-answer-invalid`: an answer for a seed pack is missing, unknown or invalid. Details:
 *   `{pack, answer, reason}`.
 * - `core.seed-regions-invalid`: the regions do not fit together, or do not fit the Markets of the
 *   database. Details: `{reason}`.
 * - `core.seed-already-seeded`: the part was already seeded, or came with a restored database.
 *   Details: `{part, name}`.
 * - `core.seed-part-unfinished`: the work after the commit of an earlier part is not done. Details:
 *   `{part, unfinished}`.
 * - `core.seed-shop-not-empty`: the database already holds data the part cannot be added to.
 *   Details: `{part, reason}`.
 * - `core.seed-after-commit-failed`: the data was committed, and the work after it failed. The next
 *   run repeats that work. Details: `{part, pack, reason}`.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export type SeedErrorCode =
    | 'core.preset-unknown'
    | 'core.preset-invalid-option'
    | 'core.preset-database-not-empty'
    | 'core.seed-pack-invalid'
    | 'core.seed-answer-invalid'
    | 'core.seed-regions-invalid'
    | 'core.seed-already-seeded'
    | 'core.seed-part-unfinished'
    | 'core.seed-shop-not-empty'
    | 'core.seed-after-commit-failed';

/**
 * @description
 * One way to fix a {@link SeedError}. It is the `Fix` type of `@vendure/common`. None of the seed
 * errors can be fixed by a command, so these fixes carry only a `description`.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export type SeedErrorFix = Fix;

/**
 * @description
 * What the database already holds when {@link applyPreset} refuses to run.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface PresetDatabaseNotEmptyDetails {
    countries: number;
    zones: number;
    taxRates: number;
    taxCategories: number;
    shippingMethods: number;
    products: number;
    orders: number;
    customers: number;
    stores: number;
    /** The preset recorded in the `vendure.seed.regions` sentinel, if one was applied. */
    appliedPreset?: string;
    /** The name of the copy the database was restored from, if its sentinel says so. */
    restoredFrom?: string;
}

/** The numbers of {@link PresetDatabaseNotEmptyDetails}. */
export type SeedRowCounts = Omit<PresetDatabaseNotEmptyDetails, 'appliedPreset' | 'restoredFrom'>;

/**
 * @description
 * An error thrown by {@link applyPreset}, {@link seedRegions} or {@link seedPack}. It carries a namespaced
 * {@link SeedErrorCode}, the details the message was built from, and fixes.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export class SeedError<Details = any> extends Error {
    readonly vendureCode: SeedErrorCode;
    readonly details: Details;
    readonly fix: SeedErrorFix[];
    /** The error behind this one, if there is one. */
    readonly cause?: unknown;

    constructor(options: {
        code: SeedErrorCode;
        message: string;
        details: Details;
        fix?: SeedErrorFix[];
        cause?: unknown;
    }) {
        super(options.message);
        this.name = 'SeedError';
        this.vendureCode = options.code;
        this.details = options.details;
        this.fix = options.fix ?? [];
        this.cause = options.cause;
    }
}

/**
 * @description
 * Whether `error` is a {@link SeedError}. It checks the shape, not the class, because the CLI can
 * load a different copy of this package than the project.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export function isSeedError(error: unknown): error is SeedError {
    const code = (error as { vendureCode?: unknown } | undefined)?.vendureCode;
    return (
        error instanceof Error &&
        typeof code === 'string' &&
        (code.startsWith('core.preset-') || code.startsWith('core.seed-'))
    );
}

export function presetDatabaseNotEmptyError(details: PresetDatabaseNotEmptyDetails) {
    let problem = `already has setup data (${describeRowCounts(details)})`;
    if (details.appliedPreset) {
        problem = `was already seeded with the "${details.appliedPreset}" preset`;
    } else if (details.restoredFrom) {
        problem = `was restored from "${details.restoredFrom}"`;
    }
    return new SeedError({
        code: 'core.preset-database-not-empty',
        message: `The database ${problem}. A preset runs once, on an empty database.`,
        details,
        fix: [
            {
                description: details.appliedPreset
                    ? `Nothing to do: the "${details.appliedPreset}" preset is already applied. Change the store in the Dashboard or with the MCP admin tools.`
                    : 'Change the existing store in the Dashboard or with the MCP admin tools, or point the config at an empty database and seed that.',
            },
        ],
    });
}

export function presetUnknownError(name: string, available: string[]) {
    return new SeedError({
        code: 'core.preset-unknown',
        message: `There is no preset called "${name}". The presets are: ${available.join(', ')}.`,
        details: { name, available },
        fix: [{ description: `Use one of: ${available.join(', ')}.` }],
    });
}

export function presetInvalidOptionError(preset: string, option: string, reason: string) {
    return new SeedError({
        code: 'core.preset-invalid-option',
        message: `The "${option}" option of the "${preset}" preset ${reason}.`,
        details: { preset, option, reason },
    });
}

export function seedPackInvalidError(source: string, reason: string) {
    return new SeedError({
        code: 'core.seed-pack-invalid',
        message: `"${source}" ${reason}.`,
        details: { source, reason },
    });
}

export function seedAnswerInvalidError(pack: string, answer: string, reason: string) {
    return new SeedError({
        code: 'core.seed-answer-invalid',
        message: `The "${answer}" answer for the "${pack}" seed pack ${reason}.`,
        details: { pack, answer, reason },
    });
}

export function seedRegionsInvalidError(reason: string) {
    return new SeedError({
        code: 'core.seed-regions-invalid',
        message: `The regions cannot be seeded: ${reason}.`,
        details: { reason },
    });
}

export function seedAlreadySeededError(part: SeedPart, name: string) {
    return new SeedError({
        code: 'core.seed-already-seeded',
        message: `The database already has its ${SEED_PART_LABELS[part]}, from "${name}". Each part is seeded once.`,
        details: { part, name },
    });
}

export function seedPartUnfinishedError(part: SeedPart, unfinished: SeedPart) {
    return new SeedError({
        code: 'core.seed-part-unfinished',
        message: `The work for the ${SEED_PART_LABELS[unfinished]} must finish before the ${SEED_PART_LABELS[part]} can be seeded.`,
        details: { part, unfinished },
    });
}

export function seedShopNotEmptyError(part: SeedPart, reason: string) {
    return new SeedError({
        code: 'core.seed-shop-not-empty',
        message: `The ${SEED_PART_LABELS[part]} cannot be seeded, because the database already has data (${reason}).`,
        details: { part, reason },
    });
}

export function seedAfterCommitFailedError(part: SeedPart, pack: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return new SeedError({
        code: 'core.seed-after-commit-failed',
        message: `The data of the "${pack}" seed pack is in the database, but the work after it failed: ${reason}. The next run repeats that work.`,
        details: { part, pack, reason },
        cause,
    });
}

/** For example "3 countries, 1 zone", or an empty string when there is nothing. */
export function describeRowCounts(counts: Partial<SeedRowCounts>): string {
    const parts: string[] = [];
    const add = (count: number | undefined, one: string, many: string) => {
        if (count) {
            parts.push(`${count} ${count === 1 ? one : many}`);
        }
    };
    add(counts.countries, 'country', 'countries');
    add(counts.zones, 'zone', 'zones');
    add(counts.taxCategories, 'tax category', 'tax categories');
    add(counts.taxRates, 'tax rate', 'tax rates');
    add(counts.shippingMethods, 'shipping method', 'shipping methods');
    add(counts.products, 'product', 'products');
    add(counts.orders, 'order', 'orders');
    add(counts.customers, 'customer', 'customers');
    if ((counts.stores ?? 0) > 1) {
        parts.push(`${String(counts.stores)} stores`);
    }
    return parts.join(', ');
}
