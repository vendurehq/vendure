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
 * Vendure never loads them. This module reads the declarations of the project's dependencies, so
 * that the CLI and the generator find the same steps. It uses `node:fs`, so it runs only in Node.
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
    if (!isPlainObject(packageJson)) {
        return [];
    }
    const name = typeof packageJson.name === 'string' ? packageJson.name : '';
    const vendure = packageJson.vendure;
    const upgrade = isPlainObject(vendure) ? vendure.upgrade : undefined;
    if (upgrade === undefined) {
        return [];
    }
    const problems: string[] = [];
    if (!name) {
        problems.push('the package.json has no name');
    }
    if (!isPlainObject(upgrade) || !Array.isArray(upgrade.steps)) {
        throw new UpgradeStepDeclarationError(name || 'a package', [
            ...problems,
            '"vendure.upgrade" must be an object with a "steps" array',
        ]);
    }
    const steps: UpgradeStep[] = [];
    const declaredExports = new Set<string>();
    upgrade.steps.forEach((entry: unknown, i: number) => {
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
            ...(typeof packageJson.version === 'string' ? { version: packageJson.version } : {}),
            phase: phase as UpgradeStepPhase,
            import: importPath as string,
            export: exportName as string,
            ...(options !== undefined ? { options: options as Record<string, unknown> } : {}),
            ...(preview !== undefined ? { preview: preview as string } : {}),
            ...(description !== undefined ? { description: description as string } : {}),
        });
    });
    if (problems.length) {
        throw new UpgradeStepDeclarationError(name || 'a package', problems);
    }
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
    const projectPackageJson = readJson(path.join(projectDir, 'package.json'), 'the project');
    const dependencies = isPlainObject(projectPackageJson) ? projectPackageJson.dependencies : undefined;
    if (!isPlainObject(dependencies)) {
        return [];
    }
    return Object.keys(dependencies)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(name => {
            const file = installedPackageJson(projectDir, name);
            return file ? readUpgradeStepDeclarations(readJson(file, name)) : [];
        });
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
