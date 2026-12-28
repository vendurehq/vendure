/*
 * The record `@vendure/create` writes of what a project was created with, at
 * `.vendure/create.json`. `@vendure/create` builds a {@link CreateRecord} and writes it.
 * `@vendure/cloud` and `vendure seed` read it through {@link parseCreateRecord}. Each package reads
 * or writes the file itself: this module imports no `node:` module, so any package can use it.
 *
 * The file is committed. It says what an empty database is seeded with, so every checkout and every
 * environment of the project gets the same start. Whether a part has been seeded is recorded in the
 * database, not here: see `seed-sentinel.ts`.
 */

import { isRecord } from './shared-utils';

/**
 * The path of the record, relative to the project directory.
 */
export const CREATE_RECORD_PATH = '.vendure/create.json';

/**
 * The format version of {@link CreateRecord}. {@link parseCreateRecord} also reads version 1. A
 * reader ignores a record with a higher version and names the version in a notice. An optional field
 * can be added without a new version, if a reader that ignores it still does the right thing.
 * Removing a field or changing its meaning needs a new version.
 */
export const CREATE_RECORD_VERSION = 2;

/** The package managers create can record. */
export const CREATE_RECORD_PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;

export type CreateRecordPackageManager = (typeof CREATE_RECORD_PACKAGE_MANAGERS)[number];

/**
 * @description
 * The value of an answer to a {@link SeedPack}.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export type SeedAnswerValue = string | number | boolean | string[];

/**
 * @description
 * The answers to a {@link SeedPack}, by name.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export type SeedAnswers = Record<string, SeedAnswerValue>;

/**
 * @description
 * Where the code of a {@link SeedPack} comes from: `@vendure/cli` itself, or a package of the
 * project. `version` is the version that was chosen. It is kept for reference: another version of
 * the same source does not seed a database again.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export type SeedSource =
    | { type: 'cli'; version: string }
    | { type: 'package'; package: string; version: string };

/**
 * @description
 * Names a {@link SeedPack}, and gives the answers for it.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export interface SeedPackReference {
    /** The name of the pack, for example `default`. */
    name: string;
    source: SeedSource;
    /** `{}` for a pack without answers. */
    answers: SeedAnswers;
}

/**
 * @description
 * A region a project sells in: a preset for one Market. It has the fields of
 * {@link MarketRegionInput}.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export interface CreateRecordRegion {
    /** The name of the preset, one of `listPresets()`. */
    preset: string;
    /** Option names mapped to string values. `{}` for a preset without options. */
    options: Record<string, string>;
    /**
     * The code of the Market. Without it, the region sets up the default Market. See
     * {@link seedRegions} for how it is found.
     */
    marketCode?: string;
    /** ISO 3166-1 alpha-2 codes of the countries the Market sells to. Without it, all of the preset. */
    countries?: string[];
}

/**
 * Whether two seeds come from the same pack: the same name from the CLI, or from the same package.
 * The version may differ.
 */
export function isSameSeedPack(
    a: Pick<SeedPackReference, 'name'> & { source: { type: string; package?: string } },
    b: Pick<SeedPackReference, 'name'> & { source: { type: string; package?: string } },
): boolean {
    return a.name === b.name && a.source.type === b.source.type && a.source.package === b.source.package;
}

/** What a project seeds into an empty database, one field for each part. */
export interface CreateRecordSeed {
    /** `[]` when no preset applies. The default Market needs a region too. */
    regions: CreateRecordRegion[];
    /** The seed pack that sets up the shop. `null` for none. */
    structure: SeedPackReference | null;
    /** The seed pack that adds sample data. `null` for none. */
    sampleData: SeedPackReference | null;
}

/**
 * The content of `.vendure/create.json`, version 2.
 */
export interface CreateRecord {
    version: typeof CREATE_RECORD_VERSION;
    /** The `@vendure/create` version that wrote the record. */
    createdWith: string;
    packageManager: CreateRecordPackageManager;
    seed: CreateRecordSeed;
    /** For example `nextjs` or `tanstack`. `null` for no storefront. */
    storefront: string | null;
    /**
     * The agent clients create's `--agents` option wrote files for, for example `claude`, `cursor`,
     * `vscode` or `codex`. A reader ignores a value it does not recognise.
     */
    agents: string[];
}

/**
 * The result of {@link parseCreateRecord}.
 *
 * - `ok`: the record.
 * - `unsupported-version`: the record has a version this reader does not know. Ignore the file and
 *   name the version in a notice. Never guess.
 * - `invalid`: the record is not valid. `field` names the first invalid field, or is `undefined`
 *   when the value is not an object.
 */
export type ParseCreateRecordResult =
    | { result: 'ok'; record: CreateRecord }
    | { result: 'unsupported-version'; version: number }
    | { result: 'invalid'; field: string | undefined; message: string };

/**
 * Checks a parsed `.vendure/create.json`, of version 1 or 2, and returns it as version 2. Fields it
 * does not know are ignored and left out of the returned record.
 *
 * In version 1, `preset` was the only region, `scenario` was the sample data, always from a package
 * and without answers, and `features` was a list that no release filled. It is left out.
 */
export function parseCreateRecord(json: unknown): ParseCreateRecordResult {
    if (!isRecord(json)) {
        return invalid(undefined, 'The record is not a JSON object');
    }
    const { version } = json;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        return invalid('version', 'version must be a positive integer');
    }
    if (version > CREATE_RECORD_VERSION) {
        return { result: 'unsupported-version', version };
    }
    if (typeof json.createdWith !== 'string' || !json.createdWith) {
        return invalid('createdWith', 'createdWith must be a non-empty string');
    }
    if (!CREATE_RECORD_PACKAGE_MANAGERS.includes(json.packageManager as CreateRecordPackageManager)) {
        return invalid(
            'packageManager',
            `packageManager must be one of ${CREATE_RECORD_PACKAGE_MANAGERS.join(', ')}`,
        );
    }
    const seed = version === 1 ? parseSeedV1(json) : parseSeed(json.seed);
    if ('result' in seed) {
        return seed;
    }
    if (json.storefront !== null && (typeof json.storefront !== 'string' || !json.storefront)) {
        return invalid('storefront', 'storefront must be a non-empty string or null');
    }
    if (!isStringArray(json.agents)) {
        return invalid('agents', 'agents must be an array of non-empty strings');
    }
    return {
        result: 'ok',
        record: {
            version: CREATE_RECORD_VERSION,
            createdWith: json.createdWith,
            packageManager: json.packageManager as CreateRecordPackageManager,
            seed,
            storefront: json.storefront,
            agents: [...json.agents],
        },
    };
}

type InvalidRecord = Extract<ParseCreateRecordResult, { result: 'invalid' }>;

const INVALID = Symbol('invalid');

function parseSeed(value: unknown): CreateRecordSeed | InvalidRecord {
    if (!isRecord(value)) {
        return invalid('seed', 'seed must be {regions, structure, sampleData}');
    }
    const regions = Array.isArray(value.regions) ? value.regions.map(parseRegion) : undefined;
    if (!regions?.every(region => region !== INVALID)) {
        return invalid(
            'seed.regions',
            'seed.regions must be an array of {preset: string, options: {[name]: string}, marketCode?: string, countries?: string[]}',
        );
    }
    const packs = { structure: parsePack(value.structure), sampleData: parsePack(value.sampleData) };
    for (const [part, pack] of Object.entries(packs)) {
        if (pack === INVALID) {
            return invalid(
                `seed.${part}`,
                `seed.${part} must be null or {name, source: {type: "cli", version} or {type: "package", package, version}, answers}`,
            );
        }
    }
    return { regions, ...(packs as Pick<CreateRecordSeed, 'structure' | 'sampleData'>) };
}

function parseSeedV1(json: Record<string, unknown>): CreateRecordSeed | InvalidRecord {
    const { preset, scenario } = json;
    const region = parseNullable(preset, value =>
        parseRegion({ preset: value.name, options: value.options }),
    );
    if (region === INVALID) {
        return invalid('preset', 'preset must be null or {name: string, options: {[name]: string}}');
    }
    const sampleData = parseNullable(scenario, value =>
        parsePack({
            name: value.name,
            source: { type: 'package', package: value.package, version: value.version },
            answers: {},
        }),
    );
    if (sampleData === INVALID) {
        return invalid('scenario', 'scenario must be null or {name, package, version}, all strings');
    }
    return { regions: region ? [region] : [], structure: null, sampleData };
}

/** `null` stays `null`, an object is parsed, and anything else is invalid. */
function parseNullable<T>(
    value: unknown,
    parse: (value: Record<string, unknown>) => T,
): T | null | typeof INVALID {
    if (value === null) {
        return null;
    }
    return isRecord(value) ? parse(value) : INVALID;
}

function parseRegion(value: unknown): CreateRecordRegion | typeof INVALID {
    if (!isRecord(value) || !isNonEmptyString(value.preset) || !isRecord(value.options)) {
        return INVALID;
    }
    const { preset, options, marketCode, countries } = value;
    if (
        !Object.values(options).every(option => typeof option === 'string') ||
        (marketCode !== undefined && !isNonEmptyString(marketCode)) ||
        (countries !== undefined && !(isStringArray(countries) && countries.length))
    ) {
        return INVALID;
    }
    return {
        preset,
        options: { ...options } as Record<string, string>,
        ...(marketCode === undefined ? {} : { marketCode }),
        ...(countries === undefined ? {} : { countries: [...countries] }),
    };
}

function parsePack(value: unknown): SeedPackReference | null | typeof INVALID {
    if (value === null) {
        return null;
    }
    if (!isRecord(value) || !isNonEmptyString(value.name) || !isRecord(value.answers)) {
        return INVALID;
    }
    const source = parseSource(value.source);
    if (source === INVALID || !Object.values(value.answers).every(isSeedAnswerValue)) {
        return INVALID;
    }
    return { name: value.name, source, answers: { ...value.answers } as SeedAnswers };
}

function parseSource(value: unknown): SeedSource | typeof INVALID {
    if (!isRecord(value) || !isNonEmptyString(value.version)) {
        return INVALID;
    }
    if (value.type === 'cli') {
        return { type: 'cli', version: value.version };
    }
    return value.type === 'package' && isNonEmptyString(value.package)
        ? { type: 'package', package: value.package, version: value.version }
        : INVALID;
}

function isSeedAnswerValue(value: unknown): value is SeedAnswerValue {
    return (
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (Array.isArray(value) && value.every(item => typeof item === 'string'))
    );
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value !== '';
}

function invalid(field: string | undefined, message: string): InvalidRecord {
    return { result: 'invalid', field, message };
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(isNonEmptyString);
}
