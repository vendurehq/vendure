/*
 * The upgrade steps that plugin packages declare for the upgrade of a database from Vendure v3 to
 * v4, in the `vendure.upgrade.steps` entry of their package.json:
 *
 * ```json
 * {
 *     "name": "@acme/quotes-plugin",
 *     "vendure": {
 *         "upgrade": {
 *             "steps": [
 *                 {
 *                     "phase": "after-channels",
 *                     "import": "@acme/quotes-plugin/upgrade",
 *                     "export": "migrateQuoteOwners",
 *                     "options": { "batchSize": 500 },
 *                     "preview": "previewQuoteOwners",
 *                     "description": "Moves the owner of each Quote from its Channel to its Store"
 *                 }
 *             ]
 *         }
 *     }
 * }
 * ```
 *
 * The generator of `@vendure/core` writes an import of each step and a call of it into the upgrade
 * migrations, and `vendure migrate upgrade preview` runs the preview exports. The runtime of
 * Vendure never loads them.
 *
 * A package also declares the v4 shape of each of its entities that was `ChannelAware` in v3, in
 * `vendure.upgrade.entities`, with the same values as `vendure-v4-entities.json`:
 *
 * ```json
 * {
 *     "name": "@acme/quotes-plugin",
 *     "vendure": {
 *         "upgrade": {
 *             "entities": {
 *                 "Quote": "StoreRecord",
 *                 "QuoteTemplate": { "shape": "Owned", "channelJoinTable": "quote_template_channels_channel" }
 *             }
 *         }
 *     }
 * }
 * ```
 *
 * The upgrade then migrates the v3 Channels join table of each such entity, as if the project's
 * own entity mapping named it. The project's mapping wins over a package, entity by entity.
 *
 * This module reads the declarations of the project's dependencies, so that the CLI and the
 * generator find the same steps and entities. It uses `node:fs`, so it runs only in Node.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Where in the upgrade a step runs:
 *
 * - `before-schema`: in the `0-prepare` migration, which runs before the schema of the upgrade is
 *   generated, so the schema diff sees what the step changed. It reads the v3 tables.
 * - `after-channels`: in the `3-data` migration, after `migrateChannelsFromV3()`, so the Stores,
 *   Markets, SalesChannels and Sellers of v4 exist, and the v3 tables are still there.
 * - `finish`: in the migration that removes the v3 tables, just before `removeLegacyChannelTables()`.
 *   With a rolling deployment that is the migration of `vendure migrate upgrade finish`.
 */
export type UpgradeStepPhase = (typeof UPGRADE_STEP_PHASES)[number];

/** Every {@link UpgradeStepPhase}, in the order they run. */
export const UPGRADE_STEP_PHASES = ['before-schema', 'after-channels', 'finish'] as const;

/** One entry of `vendure.upgrade.steps` in the package.json of a plugin package. */
export interface UpgradeStepDeclaration {
    phase: UpgradeStepPhase;
    /**
     * The module that exports the step: the package itself, or a subpath of it, such as
     * `@acme/quotes-plugin/upgrade`. Keep it free of the plugin's runtime, so that loading it for
     * a preview does not start the plugin.
     */
    import: string;
    /**
     * The name of the exported function, which the migration calls as
     * `await step(queryRunner, options)`. Unique within the package.
     */
    export: string;
    /**
     * The options of the call, as JSON. The `pluginSteps` key of `vendure-v4-upgrade.json`
     * overrides them, key by key.
     */
    options?: Record<string, unknown>;
    /**
     * The name of an exported function of the same module that previews the step without
     * changing anything: `(queryRunner, options) => Promise<UpgradeStepPreview>`. It runs on a
     * read-only connection to the v3 database, before any upgrade migration has run.
     */
    preview?: string;
    /** What the step does, in one sentence. The preview and the generated migration show it. */
    description?: string;
}

/** A declared step, with the package that declares it. */
export interface UpgradeStep extends UpgradeStepDeclaration {
    /** The name of the package that declares the step. */
    package: string;
    /** The version of that package, when its package.json has one. */
    version?: string;
}

/** A finding of the preview of a step. The CLI prefixes its code with the name of the package. */
export interface UpgradeStepPreviewFinding {
    /** A stable code, unique within the package, such as `quotes-without-owner`. */
    code: string;
    /**
     * - `info`, `warning`: reported.
     * - `decision`: the upgrade waits until the decisions file answers it, in `pluginSteps`.
     * - `blocker`: the upgrade migrations are not written until it is fixed.
     */
    severity: UpgradeStepPreviewSeverity;
    message: string;
}

/** Every severity of an {@link UpgradeStepPreviewFinding}. */
export const UPGRADE_STEP_PREVIEW_SEVERITIES = ['info', 'warning', 'decision', 'blocker'] as const;

export type UpgradeStepPreviewSeverity = (typeof UPGRADE_STEP_PREVIEW_SEVERITIES)[number];

/** What the preview export of a step returns. */
export interface UpgradeStepPreview {
    /** What the step will change, in one or a few sentences, such as "Moves 120 Quotes to 3 Stores". */
    summary: string;
    findings?: UpgradeStepPreviewFinding[];
}

/**
 * The `pluginSteps` key of `vendure-v4-upgrade.json`: options of the declared steps, by the name
 * of the package and the export of the step. They override the options of the declaration.
 */
export type UpgradeStepDecisions = Record<string, Record<string, Record<string, unknown>>>;

/**
 * The v4 shapes of an entity which was `ChannelAware` in v3, as `migrateChannelsFromV3()` of
 * `@vendure/core` migrates them:
 *
 * - `StoreAware`: assigned to any number of Stores.
 * - `StoreRecord`: belongs to exactly one Store.
 * - `Owned`: owned by a Store, a Seller, or nobody (global).
 * - `PoolScoped`: the root of a CustomerPool, such as a buyer account, linked to Stores.
 * - `Child`: belongs to another entity, and is scoped through it. Nothing to migrate.
 */
export const UPGRADE_ENTITY_SHAPES = ['StoreAware', 'StoreRecord', 'Owned', 'PoolScoped', 'Child'] as const;

export type UpgradeEntityShape = (typeof UPGRADE_ENTITY_SHAPES)[number];

/**
 * The value of an entity in the project's entity mapping that skips it: the upgrade does not
 * migrate the v3 Channels of the entity, and leaves its join table and the rows of it as they are.
 * It is for an entity that a dependency declares while the project does not use its plugin, and
 * for the join table of an entity that is not in the Vendure config. A package cannot declare it.
 */
export const UPGRADE_ENTITY_SKIP = 'Skip';

export type UpgradeEntitySkip = typeof UPGRADE_ENTITY_SKIP;

/** A shape of the project's entity mapping: a v4 shape, or {@link UPGRADE_ENTITY_SKIP}. */
export type UpgradeEntityMappingShape = UpgradeEntityShape | UpgradeEntitySkip;

/**
 * The v4 shape of an entity, or the shape with the name of the v3 join table of the entity's
 * `channels` relation, for a relation which had `@JoinTable({ name })` or an entity whose table
 * has another name than its class.
 */
export type UpgradeEntityDeclaration =
    | UpgradeEntityShape
    | { shape: UpgradeEntityShape; channelJoinTable?: string };

/** One entry of `vendure.upgrade.entities` in the package.json of a plugin package. */
export interface UpgradeEntity {
    /** The name of the package that declares the entity. */
    package: string;
    /** The version of that package, when its package.json has one. */
    version?: string;
    /** The class name of the entity. */
    entity: string;
    shape: UpgradeEntityShape;
    /** The name of the v3 join table, when it is not the default one. */
    channelJoinTable?: string;
}

/** What a package.json declares in `vendure.upgrade`. */
export interface UpgradeDeclarations {
    steps: UpgradeStep[];
    entities: UpgradeEntity[];
}

/**
 * Thrown for a package whose `vendure.upgrade` entry is not valid, or, with `file`, for a
 * package.json that is not valid JSON, so that its upgrade steps cannot be read.
 */
export class UpgradeStepDeclarationError extends Error {
    constructor(
        readonly packageName: string,
        readonly problems: string[],
        readonly file?: string,
    ) {
        super(`The upgrade steps of ${packageName} are not valid: ${problems.join('; ')}`);
    }
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * The words that cannot be the name of an import in a module, which is strict mode code. The
 * generated migration imports each step by its name, so `import { default } from "..."` would not
 * load.
 */
const RESERVED_WORDS = new Set(
    (
        'await break case catch class const continue debugger default delete do else enum export extends ' +
        'false finally for function if implements import in instanceof interface let new null package ' +
        'private protected public return static super switch this throw true try typeof var void while ' +
        'with yield'
    ).split(' '),
);

function isExportName(value: unknown): value is string {
    return typeof value === 'string' && IDENTIFIER.test(value) && !RESERVED_WORDS.has(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The steps that the package.json declares in `vendure.upgrade.steps`, checked. A package without
 * the entry declares none. An invalid entry throws an {@link UpgradeStepDeclarationError}, which
 * lists every problem. Keys a step does not know are ignored, so a newer package still loads.
 */
export function readUpgradeStepDeclarations(packageJson: unknown): UpgradeStep[] {
    return readUpgradeDeclarations(packageJson).steps;
}

/**
 * The steps and the entities that the package.json declares in `vendure.upgrade`, checked. The
 * entry has `steps`, `entities` or both. A package without the entry declares nothing. An invalid
 * entry throws an {@link UpgradeStepDeclarationError}, which lists every problem.
 */
export function readUpgradeDeclarations(packageJson: unknown): UpgradeDeclarations {
    if (!isPlainObject(packageJson)) {
        return { steps: [], entities: [] };
    }
    const name = typeof packageJson.name === 'string' ? packageJson.name : '';
    const vendure = packageJson.vendure;
    const upgrade = isPlainObject(vendure) ? vendure.upgrade : undefined;
    if (upgrade === undefined) {
        return { steps: [], entities: [] };
    }
    const problems: string[] = [];
    if (!name) {
        problems.push('the package.json has no name');
    }
    if (
        !isPlainObject(upgrade) ||
        (upgrade.steps === undefined && upgrade.entities === undefined) ||
        (upgrade.steps !== undefined && !Array.isArray(upgrade.steps))
    ) {
        throw new UpgradeStepDeclarationError(name || 'a package', [
            ...problems,
            '"vendure.upgrade" must be an object with a "steps" array, an "entities" object, or both',
        ]);
    }
    const version = typeof packageJson.version === 'string' ? packageJson.version : undefined;
    const steps = readSteps(name, version, (upgrade.steps ?? []) as unknown[], problems);
    const entities = readEntities(name, version, upgrade.entities, problems);
    if (problems.length) {
        throw new UpgradeStepDeclarationError(name || 'a package', problems);
    }
    return { steps, entities };
}

/** A class name, which TypeORM gives the entity, and the key of the entity mapping. */
const ENTITY_NAME = /^[A-Za-z_$][\w$]*$/;

/** A table name, without quotes or a schema. */
const TABLE_NAME = /^\w+$/;

function isEntityShape(value: unknown): value is UpgradeEntityShape {
    return typeof value === 'string' && (UPGRADE_ENTITY_SHAPES as readonly string[]).includes(value);
}

/** The entities of `vendure.upgrade.entities`, with the problems added to `problems`. */
function readEntities(
    name: string,
    version: string | undefined,
    value: unknown,
    problems: string[],
): UpgradeEntity[] {
    if (value === undefined) {
        return [];
    }
    if (!isPlainObject(value)) {
        problems.push('vendure.upgrade.entities must be an object of entity names and their v4 shapes');
        return [];
    }
    const shapes = UPGRADE_ENTITY_SHAPES.map(s => JSON.stringify(s)).join(', ');
    const entities: UpgradeEntity[] = [];
    for (const [entity, declaration] of Object.entries(value)) {
        const at = `vendure.upgrade.entities.${entity}`;
        if (!ENTITY_NAME.test(entity)) {
            problems.push(
                `vendure.upgrade.entities has the key ${JSON.stringify(entity)}, which is not a class name`,
            );
            continue;
        }
        const entry = isPlainObject(declaration) ? declaration : undefined;
        const shape = entry ? entry.shape : declaration;
        if (!isEntityShape(shape)) {
            problems.push(
                `${entry ? `${at}.shape` : at} must be one of ${shapes}` +
                    `${entry ? '' : ', or an object with a "shape"'}, but is ${JSON.stringify(shape)}`,
            );
            continue;
        }
        const channelJoinTable = entry?.channelJoinTable;
        if (
            channelJoinTable !== undefined &&
            (typeof channelJoinTable !== 'string' || !TABLE_NAME.test(channelJoinTable))
        ) {
            problems.push(
                `${at}.channelJoinTable must be the name of a table, but is ${JSON.stringify(channelJoinTable)}`,
            );
            continue;
        }
        entities.push({
            package: name,
            ...(version !== undefined ? { version } : {}),
            entity,
            shape,
            ...(channelJoinTable !== undefined ? { channelJoinTable } : {}),
        });
    }
    return entities;
}

/** The steps of `vendure.upgrade.steps`, with the problems added to `problems`. */
function readSteps(
    name: string,
    version: string | undefined,
    entries: unknown[],
    problems: string[],
): UpgradeStep[] {
    const steps: UpgradeStep[] = [];
    const declaredExports = new Set<string>();
    entries.forEach((entry: unknown, i: number) => {
        const at = `vendure.upgrade.steps[${i}]`;
        if (!isPlainObject(entry)) {
            problems.push(`${at} must be an object`);
            return;
        }
        const { phase, import: importPath, export: exportName, options, preview, description } = entry;
        const before = problems.length;
        if (!UPGRADE_STEP_PHASES.includes(phase as UpgradeStepPhase)) {
            problems.push(
                `${at}.phase must be one of ${UPGRADE_STEP_PHASES.map(p => JSON.stringify(p)).join(', ')}, ` +
                    `but is ${JSON.stringify(phase)}`,
            );
        }
        if (typeof importPath !== 'string' || (importPath !== name && !importPath.startsWith(`${name}/`))) {
            problems.push(
                `${at}.import must be the package "${name}" or a subpath of it, but is ${JSON.stringify(importPath)}`,
            );
        }
        if (!isExportName(exportName)) {
            problems.push(`${at}.export must be the name of an export, but is ${JSON.stringify(exportName)}`);
        } else if (declaredExports.has(exportName)) {
            problems.push(`${at}.export "${exportName}" is declared twice`);
        } else {
            declaredExports.add(exportName);
        }
        if (options !== undefined && !isPlainObject(options)) {
            problems.push(`${at}.options must be an object`);
        }
        if (preview !== undefined && !isExportName(preview)) {
            problems.push(`${at}.preview must be the name of an export, but is ${JSON.stringify(preview)}`);
        }
        if (description !== undefined && typeof description !== 'string') {
            problems.push(`${at}.description must be a string`);
        } else if (typeof description === 'string' && /[\r\n\u2028\u2029]/.test(description)) {
            problems.push(`${at}.description must be one line`);
        }
        if (problems.length > before) {
            return;
        }
        steps.push({
            package: name,
            ...(version !== undefined ? { version } : {}),
            phase: phase as UpgradeStepPhase,
            import: importPath as string,
            export: exportName as string,
            ...(options !== undefined ? { options: options as Record<string, unknown> } : {}),
            ...(preview !== undefined ? { preview: preview as string } : {}),
            ...(description !== undefined ? { description: description as string } : {}),
        });
    });
    return steps;
}

/**
 * The upgrade steps that the `dependencies` of the project's package.json declare, in the order
 * they run within a phase: by the name of the package, then in the order the package lists them.
 * Each dependency is read from the `node_modules` folders of `projectDir` and its parents, as Node
 * resolves it. A dependency that is not installed is skipped. Only `dependencies` count: the
 * migrations import the steps, so a step must be installed where the migrations run.
 */
export function findUpgradeSteps(projectDir: string): UpgradeStep[] {
    return findUpgradeDeclarations(projectDir).steps;
}

/**
 * The upgrade steps and entities that the `dependencies` of the project's package.json declare,
 * read as {@link findUpgradeSteps} reads the steps. The entities are in the same order: by the
 * name of the package, then in the order the package lists them.
 */
export function findUpgradeDeclarations(projectDir: string): UpgradeDeclarations {
    const projectPackageJson = readJson(path.join(projectDir, 'package.json'), 'the project');
    const dependencies = isPlainObject(projectPackageJson) ? projectPackageJson.dependencies : undefined;
    if (!isPlainObject(dependencies)) {
        return { steps: [], entities: [] };
    }
    const declarations = Object.keys(dependencies)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map(name => {
            const file = installedPackageJson(projectDir, name);
            return file ? readUpgradeDeclarations(readJson(file, name)) : { steps: [], entities: [] };
        });
    return {
        steps: declarations.flatMap(d => d.steps),
        entities: declarations.flatMap(d => d.entities),
    };
}

/**
 * The name TypeORM gives the v3 join table of the `channels` relation of an entity, with its
 * default naming strategy and table name: `QuoteTemplate` has `quote_template_channels_channel`.
 */
export function defaultChannelJoinTable(entity: string): string {
    // The snakeCase() of TypeORM's DefaultNamingStrategy
    const table = entity
        .replace(/([A-Z])([A-Z])([a-z])/g, '$1_$2$3')
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase();
    return `${table}_channels_channel`;
}

/**
 * The value of an entity in the project's entity mapping: a v4 shape or
 * {@link UPGRADE_ENTITY_SKIP}, or that with the name of the v3 join table.
 */
export type UpgradeEntityMappingValue =
    | UpgradeEntityMappingShape
    | { shape: UpgradeEntityMappingShape; channelJoinTable?: string };

/**
 * The entity mapping of a project, as in `vendure-v4-entities.json` or the `entities` of
 * `vendure-v4-upgrade.json`: the v4 shape of each entity by its class name, or `Skip`. `null`
 * means not decided yet.
 */
export type UpgradeEntityMapping = Record<string, UpgradeEntityMappingValue | null>;

/** An entity of the merged entity mapping, and who declared its shape. */
export interface MergedUpgradeEntity {
    entity: string;
    /** The v4 shape, or `Skip` when the project's mapping skips the entity. */
    shape: UpgradeEntityMappingShape;
    /** The v3 join table: the one declared, or {@link defaultChannelJoinTable}. */
    channelJoinTable: string;
    /** `project`: the project's own entity mapping. `package`: the package.json of a dependency. */
    source: 'project' | 'package';
    /**
     * The package that declared the entity: for `package`, the package of the shape; for an entity
     * that the project skips, the package whose declaration it skips, if any.
     */
    package?: string;
    version?: string;
}

/**
 * Two or more packages that declare one entity, or one join table, differently. Or an entity that
 * the project's mapping skips, which packages declare with different join tables, and of which
 * the mapping does not name each join table.
 */
export interface UpgradeEntityConflict {
    /** The entities that the packages declare. */
    entities: string[];
    /** Their v3 join tables: for a skipped entity, the ones that the mapping does not name. */
    channelJoinTables: string[];
    packages: string[];
    /**
     * Set when the project's mapping skips the entity: it must name each of these join tables,
     * with `{ "shape": "Skip", "channelJoinTable": "<table>" }` or with a shape.
     */
    skipped?: true;
}

/** The result of {@link mergeUpgradeEntityMapping}. */
export interface MergedUpgradeEntityMapping {
    /**
     * The mapping that the upgrade migrates: that of the project, with the declarations of the
     * packages that it does not override, and without the ones that conflict.
     */
    mapping: UpgradeEntityMapping;
    /** Each entity of the mapping with a shape, by name. */
    entities: MergedUpgradeEntity[];
    /** The declarations of packages that the project's mapping overrides. */
    overridden: UpgradeEntity[];
    /** The declarations of packages that conflict, which are left out of `mapping`. */
    conflicts: UpgradeEntityConflict[];
}

/** Whether the value of an entity mapping is {@link UPGRADE_ENTITY_SKIP}, short or with a join table. */
export function isSkippedUpgradeEntity(value: unknown): boolean {
    return (isPlainObject(value) ? value.shape : value) === UPGRADE_ENTITY_SKIP;
}

function entityShapeOf(value: unknown): UpgradeEntityMappingShape | undefined {
    const shape = isPlainObject(value) ? value.shape : value;
    return isEntityShape(shape) || shape === UPGRADE_ENTITY_SKIP ? shape : undefined;
}

function joinTableOf(entity: string, value: unknown): string {
    const table = isPlainObject(value) ? value.channelJoinTable : undefined;
    return typeof table === 'string' && table.length ? table : defaultChannelJoinTable(entity);
}

function declarationOf(entity: UpgradeEntity): UpgradeEntityDeclaration {
    return entity.channelJoinTable === undefined
        ? entity.shape
        : { shape: entity.shape, channelJoinTable: entity.channelJoinTable };
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function explicitJoinTable(value: unknown): string | undefined {
    return isPlainObject(value) && typeof value.channelJoinTable === 'string' && value.channelJoinTable
        ? value.channelJoinTable
        : undefined;
}

/** The distinct join tables that the packages declare for an entity, sorted. */
function declaredJoinTables(entity: string, packages: readonly UpgradeEntity[]): string[] {
    const tables = new Set(packages.filter(p => p.entity === entity).map(p => joinTableOf(p.entity, p)));
    return [...tables].sort(byCodeUnit);
}

/** A short `Skip` of an entity that packages declare with different join tables: it names none. */
function isAmbiguousSkip(entity: string, value: unknown, packages: readonly UpgradeEntity[]): boolean {
    return (
        isSkippedUpgradeEntity(value) &&
        !explicitJoinTable(value) &&
        declaredJoinTables(entity, packages).length > 1
    );
}

/**
 * The skipped entities that packages declare with different join tables, with the join tables
 * that the project's mapping does not name. The upgrade does not guess which one is the entity's,
 * so that none is left neither migrated nor skipped.
 */
function unnamedSkippedJoinTables(
    decided: Array<[string, unknown]>,
    packages: readonly UpgradeEntity[],
    projectTables: Set<string>,
): UpgradeEntityConflict[] {
    const conflicts: UpgradeEntityConflict[] = [];
    for (const [entity, value] of decided) {
        const declared = declaredJoinTables(entity, packages);
        // A short `Skip` names none of the tables, even when other entries name each of them
        const unnamed = explicitJoinTable(value)
            ? declared.filter(table => !projectTables.has(table))
            : declared;
        if (!isSkippedUpgradeEntity(value) || declared.length < 2 || !unnamed.length) {
            continue;
        }
        const declaring = packages.filter(
            p => p.entity === entity && unnamed.includes(joinTableOf(p.entity, p)),
        );
        conflicts.push({
            entities: [entity],
            channelJoinTables: unnamed,
            packages: [...new Set(declaring.map(p => p.package))].sort(byCodeUnit),
            skipped: true,
        });
    }
    return conflicts;
}

/**
 * The entity mapping of the upgrade: the project's own `mapping`, with the entities that the
 * `packages` declare. The project's mapping wins, entity by entity: an entry with a shape, or
 * `Skip`, overrides the declaration of a package for the same entity, or for the same join table.
 * An entry `null`, which is not decided yet, takes the shape of a package. An entry `Skip` without
 * a `channelJoinTable` has the join table that a package declares for the entity.
 *
 * Packages that declare the same entity with different shapes or join tables, or the same join
 * table for different entities, conflict: their declarations are left out, and listed in
 * `conflicts`, until the project's mapping names the entity. Packages that declare an entity the
 * same way do not conflict.
 *
 * When the project's mapping skips an entity that packages declare with different join tables,
 * the mapping must name each of those join tables: the `Skip` of the entity in the long form
 * `{ "shape": "Skip", "channelJoinTable": "<table>" }` names one, and an entry of another name with
 * a `channelJoinTable` (skipped or with a shape) names each other one. Until it does, the
 * entity is listed in `conflicts` with `skipped`, and the join tables it does not name. A short
 * `Skip` names none of them, so it is always listed, with every declared join table.
 */
export function mergeUpgradeEntityMapping(
    mapping: Record<string, unknown> | undefined,
    packages: readonly UpgradeEntity[],
): MergedUpgradeEntityMapping {
    const project = Object.entries(mapping ?? {});
    const decided = project.filter(([, value]) => entityShapeOf(value) !== undefined);
    const projectNames = new Set(decided.map(([entity]) => entity));
    // The join table of a skipped entity, which a package may name. When the packages declare it
    // with different join tables, a short `Skip` names none of them: see the conflicts below.
    const projectTableOf = (entity: string, value: unknown) => {
        const declared = declaredJoinTables(entity, packages);
        return isSkippedUpgradeEntity(value) && !explicitJoinTable(value) && declared.length === 1
            ? declared[0]
            : joinTableOf(entity, value);
    };
    const projectTables = new Set(
        decided
            .filter(([entity, value]) => !isAmbiguousSkip(entity, value, packages))
            .map(([entity, value]) => projectTableOf(entity, value)),
    );
    const overridden: UpgradeEntity[] = [];
    const remaining: UpgradeEntity[] = [];
    for (const entity of packages) {
        const table = joinTableOf(entity.entity, entity);
        if (projectNames.has(entity.entity) || projectTables.has(table)) {
            overridden.push(entity);
        } else {
            remaining.push(entity);
        }
    }
    // The declarations which share an entity name or a join table, directly or through others,
    // form a group. A group whose declarations are not all the same conflicts as a whole.
    const groups: UpgradeEntity[][] = [];
    for (const entity of remaining) {
        const table = joinTableOf(entity.entity, entity);
        const linked = groups.filter(group =>
            group.some(e => e.entity === entity.entity || joinTableOf(e.entity, e) === table),
        );
        groups.splice(0, groups.length, ...groups.filter(group => !linked.includes(group)));
        groups.push([...linked.flat(), entity]);
    }
    const conflicting = new Set<UpgradeEntity>();
    const conflicts = unnamedSkippedJoinTables(decided, packages, projectTables);
    for (const group of groups) {
        const declarations = new Set(
            group.map(e => JSON.stringify([e.entity, e.shape, joinTableOf(e.entity, e)])),
        );
        if (declarations.size < 2) {
            continue;
        }
        group.forEach(e => conflicting.add(e));
        conflicts.push({
            entities: [...new Set(group.map(e => e.entity))].sort(byCodeUnit),
            channelJoinTables: [...new Set(group.map(e => joinTableOf(e.entity, e)))].sort(byCodeUnit),
            packages: [...new Set(group.map(e => e.package))].sort(byCodeUnit),
        });
    }
    const merged: UpgradeEntityMapping = {};
    const entities: MergedUpgradeEntity[] = [];
    for (const entity of remaining) {
        if (conflicting.has(entity) || entity.entity in merged) {
            continue;
        }
        merged[entity.entity] = declarationOf(entity);
        entities.push({
            entity: entity.entity,
            shape: entity.shape,
            channelJoinTable: joinTableOf(entity.entity, entity),
            source: 'package',
            package: entity.package,
            ...(entity.version !== undefined ? { version: entity.version } : {}),
        });
    }
    for (const [entity, value] of project) {
        const shape = entityShapeOf(value);
        if (shape === UPGRADE_ENTITY_SKIP) {
            const channelJoinTable = projectTableOf(entity, value);
            // The package whose join table is skipped, or else the first that declares the entity
            const declared =
                overridden.find(p => joinTableOf(p.entity, p) === channelJoinTable) ??
                overridden.find(p => p.entity === entity);
            merged[entity] =
                channelJoinTable === joinTableOf(entity, value)
                    ? (value as UpgradeEntityMappingValue)
                    : { shape, channelJoinTable };
            entities.push({
                entity,
                shape,
                channelJoinTable,
                source: 'project',
                ...(declared ? { package: declared.package } : {}),
                ...(declared?.version !== undefined ? { version: declared.version } : {}),
            });
        } else if (shape) {
            merged[entity] = value as UpgradeEntityMappingValue;
            entities.push({ entity, shape, channelJoinTable: joinTableOf(entity, value), source: 'project' });
        } else if (!(entity in merged)) {
            // Not decided yet, and no package declares it: the preflight and the helper report it
            merged[entity] = value as UpgradeEntityMappingValue | null;
        }
    }
    return {
        mapping: merged,
        entities: entities.sort((a, b) => byCodeUnit(a.entity, b.entity)),
        overridden,
        conflicts,
    };
}

/** The package.json of an installed package, as the `node_modules` walk of Node finds it. */
function installedPackageJson(projectDir: string, name: string): string | undefined {
    let current = path.resolve(projectDir);
    while (true) {
        const file = path.join(current, 'node_modules', ...name.split('/'), 'package.json');
        if (fs.existsSync(file)) {
            return file;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            return;
        }
        current = parent;
    }
}

/**
 * The parsed content of a package.json, or `undefined` when it cannot be read. Invalid JSON throws
 * an {@link UpgradeStepDeclarationError}, so that the CLI reports it with its error code.
 */
function readJson(file: string, packageName: string): unknown {
    let content: string;
    try {
        content = fs.readFileSync(file, 'utf-8');
    } catch {
        return undefined;
    }
    try {
        return JSON.parse(content);
    } catch (e) {
        throw new UpgradeStepDeclarationError(
            packageName,
            [`${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`],
            file,
        );
    }
}

/** The steps of one phase, in the order they run. */
export function upgradeStepsOfPhase(steps: readonly UpgradeStep[], phase: UpgradeStepPhase): UpgradeStep[] {
    return steps.filter(step => step.phase === phase);
}

/**
 * The options a step is called with: those of its declaration, with the ones of the decisions
 * file over them, key by key. `undefined` when neither has any.
 */
export function upgradeStepOptions(
    step: UpgradeStep,
    decisions?: UpgradeStepDecisions,
): Record<string, unknown> | undefined {
    const decided = decisions?.[step.package]?.[step.export];
    if (!step.options && !decided) {
        return;
    }
    return { ...step.options, ...decided };
}

/**
 * The problems of the `pluginSteps` value of a decisions file: it must be an object of packages,
 * each an object of step exports, each an object of options. An empty list when it is valid.
 */
export function upgradeStepDecisionsProblems(value: unknown): string[] {
    if (!isPlainObject(value)) {
        return ['must be an object of packages'];
    }
    const problems: string[] = [];
    for (const [packageName, steps] of Object.entries(value)) {
        if (!isPlainObject(steps)) {
            problems.push(`"${packageName}" must be an object of step exports`);
            continue;
        }
        for (const [exportName, options] of Object.entries(steps)) {
            if (!isPlainObject(options)) {
                problems.push(`"${packageName}"."${exportName}" must be an object of options`);
            }
        }
    }
    return problems;
}

/**
 * The names of the steps that `pluginSteps` of a decisions file gives options to, but that no
 * installed package declares, such as a misspelt package or export.
 */
export function unknownUpgradeStepDecisions(
    steps: readonly UpgradeStep[],
    decisions: UpgradeStepDecisions | undefined,
): string[] {
    return Object.entries(decisions ?? {}).flatMap(([packageName, stepOptions]) =>
        Object.keys(stepOptions)
            .filter(exportName => !steps.some(s => s.package === packageName && s.export === exportName))
            .map(exportName => `${packageName} ${exportName}`),
    );
}

/**
 * The file name part of the migration of the `before-schema` steps: `<timestamp>-v4-upgrade-0-prepare.ts`.
 * It runs before the schema of the upgrade is generated.
 */
export const BEFORE_SCHEMA_MIGRATION_PART = '0-prepare';

/** The file of the decisions of an upgrade from v3, in the project root. See {@link V4UpgradeDecisions}. */
export const UPGRADE_DECISIONS_FILE = 'vendure-v4-upgrade.json';

/**
 * The file in the project root that maps the plugin entities to their v4 shape, which
 * `vendure codemod channels` writes. The `entities` of the decisions take its place.
 */
export const UPGRADE_ENTITY_MAPPING_FILE = 'vendure-v4-entities.json';

/** Every {@link CustomerPoolPreset}. */
export const CUSTOMER_POOL_PRESETS = ['shared', 'per-channel', 'per-seller'] as const;

/**
 * @description
 * How the Customers of a v3 database are split into CustomerPools, as a preset of the
 * `poolForChannel` option of `migrateChannelsFromV3()`:
 *
 * - `shared`: every Store is on one pool, so all Customers stay one customer base, as in v3. The
 *   migration gets no `poolForChannel`.
 * - `per-channel`: each Channel's Store gets its own pool, named by the Channel's code.
 * - `per-seller`: the Stores of the Channels of one Seller share a pool, named `seller-<id>`. A
 *   Channel without a Seller gets a pool of its own, named `channel-<code>`, so that it cannot share
 *   the name of a Seller's pool.
 *
 * @docsCategory migration
 * @docsPage V4UpgradeDecisions
 * @since 4.0.0
 */
export type CustomerPoolPreset = (typeof CUSTOMER_POOL_PRESETS)[number];

/** Every {@link DefaultChannelAssignments}. */
export const DEFAULT_CHANNEL_ASSIGNMENTS = ['global', 'store'] as const;

/**
 * @description
 * Where `migrateRoleAssignmentData()` puts the v3 grants on the default Channel:
 *
 * - `'global'`: as global assignments, which hold in every Store, including Stores created
 *   later, and for the operations which apply only globally, such as editing global entities.
 *   In v3 the default Channel saw the data of every Channel, so this is the closest match. It
 *   widens those Administrators to the Stores their Roles were not granted in. This is the
 *   default.
 * - `'store'`: in the default Channel's Store, like the grants on any other Channel. Each
 *   Administrator keeps exactly the Stores they had, but loses the operations which apply only
 *   globally.
 *
 * `previewRoleAssignmentMigration()` lists the Administrators this applies to.
 *
 * @docsCategory migration
 * @docsPage migrateRoleAssignmentData
 * @since 4.0.0
 */
export type DefaultChannelAssignments = (typeof DEFAULT_CHANNEL_ASSIGNMENTS)[number];

/** Every {@link SellerChannelKind}. */
export const SELLER_CHANNEL_KINDS = ['store', 'seller', 'seller-and-store'] as const;

/**
 * @description
 * What a v3 Channel becomes in v4:
 *
 * - `store`: a Store, like every Channel which is not a Seller.
 * - `seller`: a Seller which sells in the Stores of the marketplace. It gets no Store. Its token
 *   becomes a SalesChannel of the Store where it sells, which offers only the Seller's products.
 * - `seller-and-store`: a Seller which also had a storefront of its own. It becomes a Seller and
 *   keeps its Store, with its token, its customers and its own Orders.
 *
 * @docsCategory migration
 * @docsPage detectSellerChannels
 * @since 4.0.0
 */
export type SellerChannelKind = (typeof SELLER_CHANNEL_KINDS)[number];

/**
 * @description
 * The decisions of a v3 to v4 upgrade, from `vendure-v4-upgrade.json` in the project root. The
 * generated migrations of a v3 database pass them to the data migration helpers as literal
 * options. Every key is optional: a missing key keeps the default of the helper.
 *
 * @docsCategory migration
 * @docsPage V4UpgradeDecisions
 * @docsWeight 0
 * @since 4.0.0
 */
export interface V4UpgradeDecisions {
    /** The JSON schema of the file, which an editor reads. The upgrade ignores it. */
    $schema?: string;
    /**
     * @description
     * The CustomerPools of the Stores. For any other split, edit the `poolForChannel` option in
     * the generated `3-data` migration.
     *
     * @default 'shared'
     */
    customerPools?: CustomerPoolPreset;
    /**
     * @description
     * Where the role grants on the default Channel go. See `migrateRoleAssignmentData()`.
     */
    defaultChannelAssignments?: DefaultChannelAssignments;
    /**
     * @description
     * Whether Customers shop in the default Channel. See `migrateCustomersToPools()`.
     */
    defaultChannelIsStorefront?: boolean;
    /**
     * @description
     * The kind of a Channel by its code, instead of the detected one. See
     * `detectSellerChannels()`.
     */
    sellerChannels?: Record<string, SellerChannelKind>;
    /**
     * @description
     * The v4 shape of each plugin entity which was `ChannelAware` in v3, or `Skip` to leave its v3
     * Channels join table and rows as they are. Without it, the content of
     * `vendure-v4-entities.json` is used.
     */
    entities?: UpgradeEntityMapping;
    /**
     * @description
     * Which orders were imported from another platform. `none`: no order was imported. For a
     * rule, such as a custom field, edit the `isImportedOrder` option in the generated order
     * pricing backfill migration. See `backfillOrderPricingSnapshot()`.
     */
    importedOrders?: 'none';
    /**
     * @description
     * Whether the Vendure 3.8 migration `rescaleOrderLinePromotionAdjustments()` ran on this
     * database. See `backfillOrderPricingSnapshot()`.
     */
    v38RescaleRan?: boolean;
    /**
     * @description
     * A rolling deployment, in which v3 servers keep serving anonymous catalog reads and search
     * while the database is migrated. Writes by v3 servers are not supported, v3 workers must be
     * stopped before the migrations run, and rolling back means restoring the backup. The
     * generated migrations keep the v3 tables, and a later migration removes them once the last v3
     * server has stopped.
     *
     * @default false
     */
    rolling?: boolean;
    /**
     * @description
     * Options of the upgrade steps that plugin packages declare in their package.json, by the
     * name of the package and the export of the step, such as
     * `{ "@acme/quotes-plugin": { "migrateQuoteOwners": { "batchSize": 100 } } }`. They override
     * the options of the declaration, key by key.
     */
    pluginSteps?: UpgradeStepDecisions;
}

/**
 * The check of each key of {@link V4UpgradeDecisions}: the problems of its value. The
 * `satisfies` keeps the keys and the interface in step.
 */
const UPGRADE_DECISION_CHECKS = {
    $schema: value => (typeof value === 'string' ? [] : ['must be a string']),
    customerPools: value => oneOfProblems(value, CUSTOMER_POOL_PRESETS),
    defaultChannelAssignments: value => oneOfProblems(value, DEFAULT_CHANNEL_ASSIGNMENTS),
    defaultChannelIsStorefront: booleanProblems,
    sellerChannels: value =>
        isPlainObject(value)
            ? Object.entries(value).flatMap(([code, kind]) =>
                  oneOfProblems(kind, SELLER_CHANNEL_KINDS).map(
                      problem => `the kind of Channel ${JSON.stringify(code)} ${problem}`,
                  ),
              )
            : ['must be an object of Channel codes and their kinds'],
    entities: value => upgradeEntityMappingProblems(value),
    importedOrders: value => oneOfProblems(value, ['none']),
    v38RescaleRan: booleanProblems,
    rolling: booleanProblems,
    pluginSteps: value => upgradeStepDecisionsProblems(value),
} satisfies Record<keyof V4UpgradeDecisions, (value: unknown) => string[]>;

/** The keys of {@link V4UpgradeDecisions}, without `$schema`, which only an editor reads. */
export const UPGRADE_DECISION_KEYS = Object.keys(UPGRADE_DECISION_CHECKS).filter(
    key => key !== '$schema',
) as Array<Exclude<keyof V4UpgradeDecisions, '$schema'>>;

function oneOfProblems(value: unknown, allowed: readonly string[]): string[] {
    return allowed.includes(value as string)
        ? []
        : [
              `must be one of ${allowed.map(v => JSON.stringify(v)).join(', ')}, but is ${JSON.stringify(value)}`,
          ];
}

function booleanProblems(value: unknown): string[] {
    return typeof value === 'boolean' ? [] : [`must be true or false, but is ${JSON.stringify(value)}`];
}

/**
 * Whether the value is one of an entity mapping: a v4 shape or `Skip`, that in an object with
 * the name of the v3 join table, or `null`, which is not decided yet.
 */
export function isUpgradeEntityMappingValue(value: unknown): value is UpgradeEntityMappingValue | null {
    if (value === null || entityShapeOf(value) === undefined) {
        return value === null;
    }
    if (!isPlainObject(value)) {
        return true;
    }
    const { channelJoinTable } = value;
    return (
        (channelJoinTable === undefined || typeof channelJoinTable === 'string') &&
        Object.keys(value).every(key => key === 'shape' || key === 'channelJoinTable')
    );
}

/**
 * The problems of an entity mapping, as in `vendure-v4-entities.json` or the `entities` of
 * `vendure-v4-upgrade.json`: an object of entity names, each with a v4 shape, `Skip`, an object
 * `{ shape, channelJoinTable? }` or `null`. An empty list when it is valid.
 */
export function upgradeEntityMappingProblems(value: unknown): string[] {
    if (!isPlainObject(value)) {
        return ['must be an object of entity names and their v4 shapes'];
    }
    const shapes = [...UPGRADE_ENTITY_SHAPES, UPGRADE_ENTITY_SKIP].map(s => JSON.stringify(s)).join(', ');
    return Object.entries(value)
        .filter(([, entry]) => !isUpgradeEntityMappingValue(entry))
        .map(
            ([entity, entry]) =>
                `the entity ${JSON.stringify(entity)} must have one of ${shapes}, an object ` +
                `{ "shape", "channelJoinTable" } or null, but has ${JSON.stringify(entry)}`,
        );
}

/**
 * The problems of the decisions of an upgrade, as in `vendure-v4-upgrade.json`: an unknown key, or
 * a value of the wrong type, so that a typo does not generate the defaults. An empty list when they
 * are valid.
 */
export function upgradeDecisionsProblems(value: unknown): string[] {
    if (!isPlainObject(value)) {
        return ['must be a JSON object of upgrade decisions'];
    }
    const checks: Record<string, (value: unknown) => string[]> = UPGRADE_DECISION_CHECKS;
    // Own keys only: `in` would accept "constructor" or "toString" from the prototype as known keys
    const unknownKeys = Object.keys(value).filter(key => !Object.prototype.hasOwnProperty.call(checks, key));
    const problems = unknownKeys.length
        ? [
              `unknown keys ${unknownKeys.map(key => JSON.stringify(key)).join(', ')}. ` +
                  `The known keys are ${UPGRADE_DECISION_KEYS.join(', ')}`,
          ]
        : [];
    for (const [key, check] of Object.entries(checks)) {
        for (const problem of value[key] === undefined ? [] : check(value[key])) {
            // "rolling" must be true or false; "pluginSteps": "@acme/x" must be an object
            problems.push(problem.startsWith('must ') ? `"${key}" ${problem}` : `"${key}": ${problem}`);
        }
    }
    return problems;
}

/**
 * Thrown for decisions of an upgrade that are not valid, and for a decisions file or entity
 * mapping file that cannot be read. `source` is the file, or what else gave the decisions.
 */
export class InvalidUpgradeDecisionsError extends Error {
    constructor(
        readonly source: string,
        readonly problems: string[],
    ) {
        super(`${source} is not valid: ${problems.join('; ')}`);
        this.name = 'InvalidUpgradeDecisionsError';
    }
}

/**
 * The decisions, checked by {@link upgradeDecisionsProblems}. Throws an
 * {@link InvalidUpgradeDecisionsError} with every problem.
 */
export function assertUpgradeDecisions(value: unknown, source: string): V4UpgradeDecisions {
    const problems = upgradeDecisionsProblems(value);
    if (problems.length) {
        throw new InvalidUpgradeDecisionsError(source, problems);
    }
    return value as V4UpgradeDecisions;
}

/** A JSON file of the project that holds an object, if the file exists. */
function readJsonObjectFile(file: string): Record<string, unknown> | undefined {
    if (!fs.existsSync(file)) {
        return;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (e) {
        throw new InvalidUpgradeDecisionsError(file, [
            `not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
        ]);
    }
    if (!isPlainObject(parsed)) {
        throw new InvalidUpgradeDecisionsError(file, ['must be a JSON object']);
    }
    return parsed;
}

/** The result of {@link readUpgradeDecisionsFile}. */
export interface UpgradeDecisionsFile {
    /** The absolute path of the file, whether it exists or not. */
    file: string;
    exists: boolean;
    /** The decisions of the file, checked, or none when it does not exist. */
    decisions: V4UpgradeDecisions;
}

/**
 * Reads and checks the decisions file of the project: `file`, relative to `projectDir`, or else
 * `vendure-v4-upgrade.json` in it. A missing default file is no error: every decision then keeps
 * its default. A file that is named must exist. Throws an {@link InvalidUpgradeDecisionsError}.
 */
export function readUpgradeDecisionsFile(projectDir: string, file?: string): UpgradeDecisionsFile {
    const filePath = path.resolve(projectDir, file ?? UPGRADE_DECISIONS_FILE);
    const content = readJsonObjectFile(filePath);
    if (!content) {
        if (file) {
            throw new InvalidUpgradeDecisionsError(filePath, ['the file does not exist']);
        }
        return { file: filePath, exists: false, decisions: {} };
    }
    return { file: filePath, exists: true, decisions: assertUpgradeDecisions(content, filePath) };
}

/** The result of {@link readUpgradeEntityMappingFile}. */
export interface UpgradeEntityMappingFile {
    /** The absolute path of the file, whether it exists or not. */
    file: string;
    exists: boolean;
    /** The content of the file, not checked, or empty when it does not exist. */
    mapping: Record<string, unknown>;
}

/**
 * Reads `vendure-v4-entities.json` in `projectDir`. Its entries are not checked, so that the
 * codemod which writes the file can list the invalid ones: see
 * {@link upgradeEntityMappingProblems}. A file that is not a JSON object throws an
 * {@link InvalidUpgradeDecisionsError}.
 */
export function readUpgradeEntityMappingFile(projectDir: string): UpgradeEntityMappingFile {
    const file = path.resolve(projectDir, UPGRADE_ENTITY_MAPPING_FILE);
    const mapping = readJsonObjectFile(file);
    return { file, exists: mapping !== undefined, mapping: mapping ?? {} };
}

/** The result of {@link readProjectUpgradeEntityMapping}. */
export interface ProjectUpgradeEntityMapping {
    mapping: UpgradeEntityMapping;
    /** `decisions`: the `entities` of the decisions. `entities-file`: `vendure-v4-entities.json`. */
    source: 'decisions' | 'entities-file';
}

/**
 * The project's own entity mapping: the `entities` of the decisions, or else the checked content
 * of `vendure-v4-entities.json` in `projectDir`. An empty `entities` says nothing, so the file is
 * read. `undefined` when the project has neither.
 */
export function readProjectUpgradeEntityMapping(
    projectDir: string,
    decisions: V4UpgradeDecisions,
): ProjectUpgradeEntityMapping | undefined {
    if (decisions.entities && Object.keys(decisions.entities).length) {
        return { mapping: decisions.entities, source: 'decisions' };
    }
    const { file, exists, mapping } = readUpgradeEntityMappingFile(projectDir);
    if (!exists) {
        return;
    }
    const problems = upgradeEntityMappingProblems(mapping);
    if (problems.length) {
        throw new InvalidUpgradeDecisionsError(file, problems);
    }
    return { mapping: mapping as UpgradeEntityMapping, source: 'entities-file' };
}
